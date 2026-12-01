# A2UI Decision

`a2ui-decision` provides the framework-neutral decision-model kernel (`a2ui.decision`) built on [`a2ui-core`](../a2ui_core/README.md) and [`a2ui-agent-sdk`](../a2ui_agent/README.md).

## Installation

```bash
# Framework-neutral decision kernel
pip install a2ui-decision

# With ADK tool UI integration
pip install "a2ui-decision[adk]"

# With ADK + A2A post-model UI integration
pip install "a2ui-decision[adk-a2a]"
```

The base installation depends only on `a2ui-core` and `a2ui-agent-sdk`, with no dependency on `google-adk`, `a2a-sdk`, `google-genai`, or `httpx`.

## Contents

Available with the base install (`a2ui.decision`):

- `DecisionModel`, `DecisionBatch`, `DecisionQuestion`, `DecisionAnswer`, `DecisionDistribution`, `DecisionModelError`: Vendor-agnostic contract and data models for structured decision batches.
- `ask`, `yes_no`, `choice`, `score`, `QuestionSpec`, `DecisionAnswers`: Ergonomic helpers for composing and invoking decision batches.
- `CatalogDecisionGraph`, `ComponentNodeSpec`, `ComponentSlot`, `SlotKind`: Catalog-agnostic component and slot graph built on `a2ui.utils.CatalogSchemaInspector`.
- `inspect_pointers`, `inspect_payload_pointers`, `redact_payload`, `PointerSummary`, `DefaultSecretFilter`, `BasicEnglishTypeClassifier`, `SemanticType`: RFC 6901 JSON Pointer inspection, semantic classification, and secret redaction for structured payloads.
- `MockDecisionModel`, `Calibration`, `answer_from_distribution`, `invoke_decision_model`: Deterministic offline model and calibration utilities for testing and evaluation.

Public SDK seams consumed from `a2ui-agent-sdk`:

- `a2ui.utils.CatalogSchemaInspector`, `a2ui.utils.PropertyInfo`, `a2ui.utils.resolve_default_catalog_id`: Read-only catalog schema inspection.
- `a2ui.transformers.macros.get_macro_spec`, `a2ui.transformers.macros.build_inference_catalogs`, `a2ui.transformers.macros.lower_messages`: Macro introspection and transport lowering.

## Running tests

From the repository root in an isolated environment:

```bash
uv run --isolated --no-project --with ./python/a2ui_core --with ./python/a2ui_agent --with ./python/a2ui_decision --with pytest pytest python/a2ui_decision/tests
```

## Building

From `python/a2ui_decision`:

```bash
uv build
```
