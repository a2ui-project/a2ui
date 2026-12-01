# A2UI Agent Experimental

`a2ui-agent-experimental` holds experimental agent extensions for A2UI, built on [`a2ui-core`](../a2ui_core/README.md) and [`a2ui-agent-sdk`](../a2ui_agent/README.md). Each experiment is a separate subpackage of the `a2ui.experimental` namespace. The first one is `a2ui.experimental.decision`, the framework-neutral decision-model kernel.

Everything in this package can change or be removed in any release. The entry points emit a `FutureWarning` when they are used. Set the `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS` environment variable to `1` to silence the warnings.

## Installation

```bash
# Framework-neutral experiments
pip install a2ui-agent-experimental

# With ADK tool UI integration
pip install "a2ui-agent-experimental[adk]"

# With ADK + A2A post-model UI integration
pip install "a2ui-agent-experimental[adk-a2a]"
```

The base installation depends only on `a2ui-core` and `a2ui-agent-sdk`, with no dependency on `google-adk`, `a2a-sdk`, `google-genai`, or `httpx`.

## Contents

Available with the base install (`a2ui.experimental.decision`):

- `DecisionModel`, `DecisionBatch`, `DecisionQuestion`, `DecisionAnswer`, `DecisionDistribution`, `DecisionModelError`: Vendor-agnostic contract and data models for structured decision batches.
- `ask`, `yes_no`, `choice`, `score`, `QuestionSpec`, `DecisionAnswers`: Ergonomic helpers for composing and invoking decision batches.
- `CatalogDecisionGraph`, `ComponentNodeSpec`, `ComponentSlot`, `SlotKind`: Catalog-agnostic component and slot graph built on `a2ui.utils.CatalogSchemaInspector`.
- `inspect_pointers`, `inspect_payload_pointers`, `redact_payload`, `PointerSummary`, `DefaultSecretFilter`, `BasicEnglishTypeClassifier`, `SemanticType`: RFC 6901 JSON Pointer inspection, semantic classification, and secret redaction for structured payloads.
- `MockDecisionModel`, `Calibration`, `answer_from_distribution`, `invoke_decision_model`: Deterministic offline model and calibration utilities for testing and evaluation.

Public SDK seams consumed from `a2ui-agent-sdk`:

- `a2ui.utils.CatalogSchemaInspector`, `a2ui.utils.PropertyInfo`, `a2ui.utils.resolve_default_catalog_id`: Read-only catalog schema inspection. `CatalogSchemaInspector` is itself experimental and warns when it is constructed.
- `a2ui.transformers.macros.MacroExpander`: Builds inference catalogs from `@macro` functions with `transform_catalogs` and lowers macro components with `transform_to_transport`. Pass `on_collision="shadow"` to drop a macro whose name a base catalog already defines.
- `a2ui.utils.seed_surface_catalogs`, `a2ui.utils.commit_or_validate_messages`: Resolve each surface's catalog across turns, then commit the lowered messages atomically to a `RendererState` or validate them statelessly.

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
