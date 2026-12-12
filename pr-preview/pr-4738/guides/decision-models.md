# How to Use Decision Models with A2UI

> Delegate the layout decisions an LLM makes while writing a screen to a decision model, one at a time or all together, with the experimental a2ui-agent-experimental package.

Canonical URL: https://a2ui.org/guides/decision-models/

When an LLM writes a screen, it makes five decisions on the way: whether to show a screen, which components to use, how to lay them out, which optional components to include, and which value goes in which slot. All five happen inside one generation, so you cannot time, test or replace any one of them.

A [decision model](/concepts/glossary/#decision-model) answers a batch of typed questions (yes or no, pick one, score this) in one short call and returns a probability with each answer. The [`a2ui-agent-experimental`](https://pypi.org/project/a2ui-agent-experimental/) package turns each of the five decisions into such a question, so you can delegate any of them to a decision model and leave the rest with the LLM.

> **Note**
  Everything in `a2ui-agent-experimental` can change or be removed in any release. It is a Python
  package; the TypeScript and Dart Agent SDKs have no decision-model support yet. `DecisionFormat`,
  `ToolPointerBinder`, `GatedTemplateEvaluator` and `ProseSurfaceUpgrader` accept only v1.0 catalogs
  and raise an error for earlier versions, and the predicate agent functions answer v1.0
  `callAgentFunction` calls. `DecisionCascadeRouter` also accepts v0.9 and v0.9.1 catalogs. The A2UI
  messages the package produces are standard messages, so renderers need no changes.

## The five decisions

Each decision is optional and independent, and each has its own class in the package. Delegate only the decisions your use case needs. The strategies stack: each one you add takes one more decision from the LLM, in any combination. Fallback is built into the package: when the decision model is not confident, the turn can fall back to Express, where the LLM writes the layout as it does without a decision model (see [When the decision model is not sure](#when-the-decision-model-is-not-sure)). `DecisionFormat` composes the strategies too, but it does not run all of them: by default it asks no pruning questions, does not act on the gate, and takes one path per turn. If none of them fits, you can still [ask your own questions](#ask-a-question) with `ask()`.

| Decision            | The question                                             | SDK class                                  | What changes                                                                                          |
| :------------------ | :------------------------------------------------------- | :----------------------------------------- | :---------------------------------------------------------------------------------------------------- |
| Surface decision    | Does this turn need a screen at all?                     | `DecisionCascadeRouter`                    | On a text-only turn no surface is created and the catalog stays out of the prompt.                    |
| Component selection | Which components does it need?                           | `DecisionCascadeRouter`                    | A smaller [catalog](/concepts/catalogs/) goes into the prompt.                                   |
| Template selection  | How is the screen laid out?                              | `DecisionCascadeRouter` and your templates | A template you registered is selected instead of a layout the LLM invents.                            |
| Optional components | Which optional components appear?                        | `GatedTemplateEvaluator`                   | Components marked `a2ui_gate` or `a2ui_variant` in a template are kept or removed.                    |
| Data binding        | Which value goes in which slot?                          | `ToolPointerBinder`                        | Each slot gets a path into the [data model](/concepts/data-binding/). The LLM retypes no values. |
| Composed            | Template selection, optional components and data binding | `DecisionFormat`                           | The LLM writes a small JSON block with no components in it.                                           |

The content of the screen (the data, the labels and the actions) stays with the LLM in every setup.

The diagram below shows the [Express](/concepts/inference-formats/) block an LLM writes for "Where is my order A-1042?", with each token marked by the decision behind it. Step through it to stack one more strategy at a time: earlier steps stay checked and the strategy each step adds is shown in green. The order is only for the walkthrough; every strategy is optional and works on its own, so you can also select any decision by itself. The panels below the code say what changes and which class does it.

What each step of the diagram means:

- **Express only:** the LLM reads all 18 Basic catalog components and writes the whole Express block. All five decisions are made inside that one generation.
- **+ Surface decision:** `DecisionCascadeRouter` first asks `gate:needs_ui`. If the turn needs no screen, the LLM answers in text and never reads the catalog.
- **+ Component selection:** the router also asks one `prune:*` question per component, so the LLM reads only the components this request needs (4 of 18 here).
- **+ Template selection:** with templates registered, the router also asks `route:template`. The chosen template fixes the layout, so the LLM no longer arranges components.
- **+ Optional components:** `GatedTemplateEvaluator` asks one yes-or-no question for each optional component of the template, such as the "Running late" line.
- **+ Data binding:** `ToolPointerBinder` decides which field of the tool result fills each slot, so the LLM does not retype the values.
- **`DecisionFormat`:** the LLM writes only a `DecisionBlock` with the content. `DecisionFormat` picks the template, its optional components and the bindings. By default it asks no pruning questions and does not act on the gate.

Each decision is optional. The steps stack them in order to show the full picture, but you can delegate any one of them on its own. At every step, a turn the decision model is not sure about can fall back to Express.

## Install

#### Python

```bash
pip install a2ui-agent-experimental
```

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

The package depends only on `a2ui-core` and `a2ui-agent-sdk`. Its entry points emit a `UserWarning` when used. Set `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS=1` to silence it.

## Ask a question

`ask()` sends one batch of questions and returns one answer per question. `MockDecisionModel` runs offline on a keyword heuristic, which is enough to wire your code and tests.

#### Python

```python
import asyncio

from a2ui.experimental.decision import MockDecisionModel, ask, choice, yes_no

async def main() -> None:
    answers = await ask(
        MockDecisionModel(),
        "Where is my order A-1042?",
        needs_screen=yes_no("Does this request need a screen?"),
        card=choice(
            "Which card fits the request?",
            ["order_details", "flight_status", "refund_form"],
        ),
    )
    print("needs_screen:", round(answers["needs_screen"].yes, 2))
    print("card:", answers["card"].top())

asyncio.run(main())
```

```text title="Output"
needs_screen: 0.5
card: ('order_details', 0.9482491478153083)
```

The mock has no opinion on the yes-or-no question, which is why it reports 0.5. A real decision model returns a calibrated probability for every answer.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

## Route turns with DecisionCascadeRouter

`DecisionCascadeRouter` asks one batch before the LLM runs: a gate question (`gate:needs_ui`), a tier question (`route:tier`), a `route:template` question when you register templates, and one `prune:*` question per component.

#### Python

```python
import asyncio

from a2ui.core.basic_catalog import BasicCatalog
from a2ui.experimental.decision import MockDecisionModel
from a2ui.experimental.decision.cascade import DecisionCascadeRouter

async def main() -> None:
    model = MockDecisionModel()
    router = DecisionCascadeRouter(model)
    decision = await router.route(
        "Show a form to edit my shipping address", [BasicCatalog("v1.0")]
    )
    print(decision.tier.value, len(model.batches[-1].questions))

asyncio.run(main())
```

```text title="Output"
pruned_catalog 20
```

For the Basic catalog this batch has 20 questions (one gate, one tier and 18 pruning questions; this example registers no templates) and goes out in one call.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

`decision.tier` is one of `text_only`, `template`, `pruned_catalog`, `full_catalog` or `sandbox_app`, and `decision.catalogs` holds the catalogs to prompt with. If no template reaches `template_min_confidence` (0.70 by default), the router returns the next-ranked catalog tier instead, so the LLM writes Express for that turn. Pass `latency_budget_ms` to `route()` when a turn has a deadline, such as a voice session. To skip pruning, for example with a small catalog, set `config=CascadeConfig(max_questions=...)` below the batch size: the router leaves out the `prune:*` questions and returns `full_catalog` instead of `pruned_catalog`.

## Compose strategies with DecisionFormat

`DecisionFormat` is an [inference format](/concepts/inference-formats/). Under it the LLM writes a `DecisionBlock`: what to show and what the user can do, with no component names. The decision model then picks a layout and binds the values.

#### Python

```python
import asyncio

from a2ui.agent import A2uiPart, TextPart, to_message_dicts
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.experimental.decision import MockDecisionModel
from a2ui.experimental.decision.format import DecisionFormat
from a2ui.experimental.decision.presets import BASIC_CATALOG_PRESET

# What the LLM writes under DecisionFormat.
LLM_REPLY = """Here is your order.
<a2ui>
{
  "surfaceId": "order",
  "intent": "Show the status of one order and let the user track it.",
  "title": "Order A-1042",
  "payload": {"order": {"id": "A-1042", "status": "Delayed", "eta": "Dec 14"}},
  "actions": {"track": "Track package"}
}
</a2ui>"""

async def main() -> None:
    fmt = DecisionFormat(
        [BasicCatalog("v1.0")],
        MockDecisionModel(),
        presets=[BASIC_CATALOG_PRESET],
    )
    system_prompt = fmt.prompt_generator.generate()  # Add this to your LLM call.
    parts = await fmt.create_parser().parse_response_async(LLM_REPLY)
    for part in parts:
        if isinstance(part, TextPart):
            print("text:", part.text.strip())
        elif isinstance(part, A2uiPart):
            for message in to_message_dicts(part.a2ui):
                print("message:", next(k for k in message if k != "version"))

asyncio.run(main())
```

```text title="Output"
text: Here is your order.
message: createSurface
message: updateComponents
message: updateDataModel
```

That block took two decision calls.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

`DecisionFormat` does not run every strategy on every turn:

- It asks no pruning questions by default, because the LLM reads no catalog, and it does not act on the gate, because the LLM already chose to write a block. `default_cascade_config()` sets `max_questions=2` and `needs_ui_threshold=0.0`. Pass your own `cascade_config` in `DecisionFormatConfig` to prune the catalogs handed to `fallback_fn`.
- Each turn takes one path, reported in `SynthesisResult.tier`: a template with its optional components, direct binding onto catalog components, the cached layout, or a fallback.
- You can switch paths off in `DecisionFormatConfig` with `enable_direct_catalog_binding`, `enable_cache` and `fallback_to_express`.

The prompt rules that teach the LLM the block contain no catalog schema, so the prompt stays the same size however many components you have.

`BASIC_CATALOG_PRESET` supplies layouts for the [Basic catalog](/specification/v1.0-basic-catalog-implementation-guide/). For your own catalog, pass your own `presets`, `templates` or `macros`. Without any, `DecisionFormat` binds the payload directly onto catalog components.

> **Note**
  `A2uiRequestProcessor.parse_response()` calls the parser synchronously, which raises
  `RuntimeError` inside a running event loop such as ADK, A2A or FastAPI. In those, take the parser
  from `fmt.create_parser()` and await `parse_response_async()` as shown above.

## When the decision model is not sure

For each `DecisionBlock`, `DecisionFormat` tries a fixed sequence of paths and stops at the first one that produces a surface. A block that sets `delete` removes the surface. A block whose payload has the same shape as the previous turn's reuses the cached layout and sends only the data. Otherwise the first decision call routes the turn and picks a template. If a preset or template wins, a second call answers its gates, variants and slot bindings together. If none fits, the payload is bound directly onto catalog components, and if that fails too, the turn falls back to Express or to your own generator.

The Express fallback runs when the block carries a `fallbackDsl` field with an Express snippet (`fallback_to_express` is on by default) or when you pass `fallback_fn`. The default prompt rules do not ask the LLM for `fallbackDsl`, so add it to your prompt if you want that path. With neither, a turn whose template the decision model is not sure about still renders the closest template and sets `SynthesisResult.degraded`.

```mermaid
sequenceDiagram
    participant Agent as Agent server
    participant LLM
    participant Format as DecisionFormat
    participant Model as Decision model
    participant Renderer
    Agent->>LLM: Prompt with the DecisionBlock rules
    LLM-->>Agent: Reply text and a DecisionBlock
    Agent->>Format: Parse the reply
    Format->>Model: Call 1: route the turn and pick a template
    Model-->>Format: Answers with probabilities
    alt A preset or template wins
        Format->>Model: Call 2: gates, variants and slot bindings
        Model-->>Format: Answers with probabilities
    else No template fits
        Format->>Format: Bind directly onto catalog components, or fall back
    end
    Format-->>Agent: createSurface, updateComponents, updateDataModel
    Agent->>Renderer: Standard A2UI v1.0 messages
```

Every answer carries a probability, and you set the thresholds in `DecisionFormatConfig`. `SynthesisResult.tier` reports which path ran:

| Tier value                                         | What ran                                                             |
| :------------------------------------------------- | :------------------------------------------------------------------- |
| `template`                                         | A preset or template was selected and bound.                         |
| `direct_binding`                                   | The payload was bound directly onto catalog components.              |
| `fallback_dsl`                                     | The block's `fallback_dsl` was compiled with Express.                |
| `fallback_full_catalog`, `fallback_pruned_catalog` | Your `fallback_fn` generated the screen, usually by calling the LLM. |
| `cached`                                           | The payload had the same shape as before, so only the data was sent. |
| `delete`                                           | The block removed the surface.                                       |

A turn that falls back costs what it costs with Express today. The decision path does not have to cover every request to be worth adding.

## The prose and rpc strategies

Two more strategies in the package, `prose` and `rpc`, do not replace a decision inside the generation.

### Upgrade a plain-text reply with ProseSurfaceUpgrader

`ProseSurfaceUpgrader` runs after a plain-text agent has replied, so the agent's prompt does not change. One decision batch asks `gate:has_structured_content` and `select:template`. A `FieldExtractor` then fills each `TypedFieldSpec` of the chosen `ProseTemplateSpec` from the reply. If any check fails, `upgrade()` abstains and the user sees the text alone. The diagram below shows the three outcomes of `upgrade()`; the probabilities are illustrative, and the reasons are the ones the package returns. See the [Card Dealer sample](https://github.com/a2ui-project/labs/tree/main/samples/card-dealer).

What each outcome in the diagram means:

- **Surface created:** `gate:has_structured_content` passes and `select:template` picks `order_details`. The extractor finds `/orderId`, `/status` and `/estimatedDelivery` in the reply. `upgrade()` returns `createSurface` and `updateDataModel`, and the user sees a card under the text.
- **Abstained at the gate:** the reply is general guidance with no record values. The gate answer is below `gate_threshold`, so `upgrade()` abstains with the reason `structured-content gate 0.040 below gate_threshold 0.500`. The extractor never runs.
- **Abstained on a missing field:** both questions pass, but the reply never gives the order number, which the template requires. `upgrade()` abstains with `missing field '/orderId'` instead of inventing a value.

In every case the text reply reaches the user unchanged. The card is added only when every check passes.

### Validate form input over RPC with build_predicate_agent_functions

`build_predicate_agent_functions` turns each `NamedPredicateSpec` into an `AgentFunction` that a form can call from [`@checks`](/concepts/actions-and-functions/), such as "is this agenda about the launch?" The question text stays on your server, the renderer sends only the value, and a `SessionRateLimiter` caps calls per session. The function's schema accepts only a string `value`, so if you validate a surface whose check binds `{"@path": ...}`, declare the function with a schema that also accepts a path, as the Typeahead sample does. The diagram below shows the `callAgentFunction` and `agentFunctionResponse` messages for each of the three responses. See the [Typeahead sample](https://github.com/a2ui-project/labs/tree/main/samples/typeahead).

What each response in the diagram means:

- **`value: true`:** the renderer sends `callAgentFunction` for `agenda_on_topic` with the field's value. The agent checks the length and the session's rate limit, asks `predicate:agenda_on_topic`, and replies with `agentFunctionResponse` carrying `value: true`. The check passes.
- **`value: false`:** the same call for an off-topic agenda gets `value: false`. The field shows the check's message, and a button with the same check is disabled.
- **`RATE_LIMITED` error:** the session has made more calls than the limit allows (10 per minute by default), so `SessionRateLimiter` refuses the call before the decision model runs, and the reply carries an error with the code `RATE_LIMITED`.

The question itself never leaves the server: the renderer only ever sends the value and gets back true, false or an error.

## Connect your own decision model

A decision model is any async callable that takes a `DecisionBatch` and returns one `DecisionAnswer` per question. The package ships no network client, so you write the call to your model service. For each question, send its `prompt` and its `candidates()` (`yes` and `no` for a yes-or-no question, the options plus `none` for a choice), then wrap the probabilities you get back with `answer_from_distribution()`, which normalizes them for each question kind.

#### Python

```python
import asyncio
from collections.abc import Sequence

from a2ui.experimental.decision import (
    DecisionAnswer,
    DecisionBatch,
    DecisionDistribution,
    answer_from_distribution,
    ask,
    choice,
    yes_no,
)

async def score_candidates(
    request: str | None, prompt: str, candidates: Sequence[str]
) -> dict[str, float]:
    # Replace this with a call to your decision model service.
    return {candidate: 1 / len(candidates) for candidate in candidates}

async def my_decision_model(batch: DecisionBatch) -> list[DecisionAnswer]:
    scores = await asyncio.gather(
        *(score_candidates(batch.state, q.prompt, q.candidates()) for q in batch.questions)
    )
    return [
        answer_from_distribution(question, DecisionDistribution(probabilities))
        for question, probabilities in zip(batch.questions, scores)
    ]

async def main() -> None:
    answers = await ask(
        my_decision_model,
        "Where is my order A-1042?",
        needs_screen=yes_no("Does this request need a screen?"),
        card=choice("Which card fits the request?", ["order_details", "refund_form"]),
    )
    print("needs_screen:", answers["needs_screen"].yes)
    print("card:", answers["card"].top())

asyncio.run(main())
```

```text title="Output"
needs_screen: 0.5
card: ('order_details', 0.3333333333333333)
```

The stand-in scorer splits the probability evenly, so the choice question gives a third each to `order_details`, `refund_form` and `none`.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

Pass `my_decision_model` anywhere this guide passes `MockDecisionModel()`. If your service can answer a whole batch in one request, send the batch in one request instead of one per question: the latency figures below are per batch.

The A2UI repository has HTTP adapters for Google's `gemini-decision-1` and for [Jev](https://docs.typesafe.ai/) from TypeSafe in [`tools/decision_adapters`](https://github.com/a2ui-project/a2ui/tree/main/tools/decision_adapters). It is an internal package used by the samples and evaluations and is not published on PyPI, but it shows a complete adapter for each service.

## Measured latency

The [Typeahead sample](https://github.com/a2ui-project/labs/tree/main/samples/typeahead) reports the latency of one decision batch with a median of five questions, over 30 batches per model:

| Decision model      | Median | 95th percentile |
| :------------------ | -----: | --------------: |
| Jev (`jev-1.14.0`)  | 113 ms |          221 ms |
| `gemini-decision-1` | 428 ms |          803 ms |

These are per-batch figures from the sample's benchmark script, not end-to-end turn times. Timings vary by region and network.

The [A2UI evaluation framework](https://github.com/a2ui-project/a2ui/tree/main/eval) also has a `decision` strategy that runs `DecisionFormat` on the project's datasets next to Express, for maintainers comparing the two formats.

## Samples

- [Typeahead](https://github.com/a2ui-project/labs/tree/main/samples/typeahead) builds a meeting card as you type, with a trace panel that shows every decision, its probability and the batch latency. It uses the router, the binder, gated templates and a predicate.
- [Card Dealer](https://github.com/a2ui-project/labs/tree/main/samples/card-dealer) upgrades a plain-text agent's replies into cards with the prose upgrader.
- The [decision playground](https://github.com/a2ui-project/a2ui/tree/main/samples/agent/adk/decision_playground) in the A2UI repository runs each strategy behind an ADK agent, with a Lit client that shows each decision batch and the messages it produced.

Typeahead and Card Dealer start without an API key on a keyword stand-in and switch to a real decision model with `DECISION_BACKEND`. Each sample's README has a recording of it running.

## Where it stops

- Decision models choose among things you described in advance. For open-ended requests that need a component no template covers, keep Express, or keep the Express fallback on.
- The descriptions you write for templates, cards, fields and conditions are what the decision model reads. Write them with the same care as a catalog.
- The package is Python only.

## Related pages

- [Inference Formats](/concepts/inference-formats/) explains how a format turns model output into A2UI messages.
- [How to Extend the A2UI Agent SDK](/guides/extending-the-agent-sdk/) documents the extension points this package is built on.
- [Agent SDK Extensions](/ecosystem/extensions/) lists this package and other extensions.
