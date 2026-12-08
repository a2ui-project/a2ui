## 0.1.0

<!-- release-notes: a2ui-agent-experimental 0.1.0 range 2d09ce0d03e2c1ecec4927ab5e47aa212990648f..e832da6f4c03324164b0ce31fb73533c7ebb428d -->

- Add five decision-model synthesis tracks under `a2ui.experimental.decision` (`cascade`, `binder`, `rpc`, `gated`, and `prose`), plus root exports `ActionSpec`, `ExpressSurfaceSpec`, and `coerce_decision_payload`, and the `a2ui.experimental.decision.payload` facade (`DefaultSecretFilter`, `is_secret_pointer`, `inspect_pointers`, `redact_payload`, `split_pointer`). [#4474](https://github.com/a2ui-project/a2ui/pull/4474)
- Add the `a2ui-agent-experimental` package, whose `a2ui.experimental.decision` subpackage provides the framework-neutral decision kernel (`DecisionModel`, `DecisionBatch`, `DecisionQuestion`, `DecisionAnswer`, `DecisionAnswer.pick`, `ask`, `yes_no`, `choice`, `score`, `QuestionSpec`, `DecisionAnswers`, `CatalogDecisionGraph`, `inspect_pointers`, `redact_payload`, and `MockDecisionModel`) built on `a2ui-core` and `a2ui-agent-sdk`. [#4473](https://github.com/a2ui-project/a2ui/pull/4473)
