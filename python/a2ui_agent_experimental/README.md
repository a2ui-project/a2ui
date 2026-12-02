# A2UI Agent Experimental

`a2ui-agent-experimental` holds experimental agent extensions for A2UI, built on [`a2ui-core`](../a2ui_core/README.md) and [`a2ui-agent-sdk`](../a2ui_agent/README.md). Each experiment is a separate subpackage of the `a2ui.experimental` namespace. The first one is `a2ui.experimental.decision`, the framework-neutral decision-model kernel.

Everything in this package can change or be removed in any release. The entry points emit a `UserWarning` when they are used. Set the `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS` environment variable to `1` to silence the warnings.

## Installation

```bash
pip install a2ui-agent-experimental
```

This package depends only on `a2ui-core` and `a2ui-agent-sdk`, with no dependency on `google-adk`, `a2a-sdk`, `google-genai`, or `httpx`.

## Contents

Available in `a2ui.experimental.decision`:

- `DecisionModel`, `DecisionBatch`, `DecisionQuestion`, `QuestionKind`, `DecisionAnswer`, `DecisionDistribution`, `DecisionModelError`, `DecisionErrorCode`, `ConversationTurn`, `InputPart`, `TextInputPart`, `MediaInputPart`, `MediaModality`, `MediaResolution`: Vendor-agnostic contract, multimodal inputs, and data models for structured decision batches.
- `ask`, `yes_no`, `choice`, `score`, `QuestionSpec`, `DecisionAnswers`: Ergonomic helpers for composing and invoking decision batches.
- `CatalogDecisionGraph`, `ComponentKey`, `ComponentNodeSpec`, `ComponentSlot`, `SlotKind`: Catalog-agnostic component and slot graph built on `a2ui.utils.experimental.CatalogSchemaInspector`.
- `inspect_pointers`, `redact_payload`, `PointerSummary`, `SemanticType`: RFC 6901 JSON Pointer inspection, semantic classification, and secret redaction for structured payloads.
- `MockDecisionModel`, `Calibration`, `answer_from_distribution`, `invoke_decision_model`: Deterministic offline model and calibration utilities for testing and evaluation.

Public APIs consumed from `a2ui-agent-sdk`:

- `a2ui.utils.experimental.CatalogSchemaInspector`, `PropertyInfo`, `PropertyKind`, `PropertyValueType`: Read-only catalog schema inspection. `CatalogSchemaInspector` is itself experimental and warns when it is constructed.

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
