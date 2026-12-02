## Unreleased

- Add five decision-model synthesis tracks under `a2ui.experimental.decision` (`cascade`, `binder`, `rpc`, `gated`, and `prose`), plus root exports `ActionSpec`, `ExpressSurfaceSpec`, and `coerce_decision_payload`. [#4474](https://github.com/a2ui-project/a2ui/pull/4474)
- Add the `a2ui-agent-experimental` package, whose `a2ui.experimental.decision` subpackage provides the framework-neutral decision kernel (`DecisionModel`, `DecisionBatch`, `DecisionQuestion`, `DecisionAnswer`, `DecisionAnswer.pick`, `ask`, `yes_no`, `choice`, `score`, `QuestionSpec`, `DecisionAnswers`, `CatalogDecisionGraph`, `inspect_pointers`, `redact_payload`, and `MockDecisionModel`) built on `a2ui-core` and `a2ui-agent-sdk`. [#4473](https://github.com/a2ui-project/a2ui/pull/4473)
