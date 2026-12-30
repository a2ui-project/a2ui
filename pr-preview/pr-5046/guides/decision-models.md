# How to Use Decision Models with A2UI

> Delegate the layout decisions an LLM makes while writing a screen to a decision model, one at a time or all together, with the experimental a2ui-agent-experimental package.

Canonical URL: https://a2ui.org/guides/decision-models/

When an LLM writes a screen, it makes five decisions on the way: whether to show a screen, which components to use, how to lay them out, which optional components to include, and which value goes in which slot. All five happen inside one generation, so you cannot time, test or replace any one of them.

A [decision model](https://a2ui.org/concepts/glossary/#decision-model) answers a batch of typed questions (yes or no, pick one, score this) in one short call and returns a probability with each answer. The [`a2ui-agent-experimental`](https://pypi.org/project/a2ui-agent-experimental/) package turns each of the five decisions into such a question, so you can delegate any of them to a decision model and leave the rest with the LLM.

> **Note**
  Everything in `a2ui-agent-experimental` can change or be removed in any release. It is a Python
  package; the TypeScript and Dart Agent SDKs have no decision-model support yet. `DecisionFormat`,
  `ToolPointerBinder`, `GatedTemplateEvaluator` and `ProseSurfaceUpgrader` accept only v1.0 catalogs
  and raise an error for earlier versions, and the predicate agent functions answer v1.0
  `callAgentFunction` calls. `DecisionCascadeRouter` also accepts v0.9 and v0.9.1 catalogs. The A2UI
  messages the package produces are standard messages, so renderers need no changes.

## Decisions you can delegate

Every strategy is optional, yet they compose: delegate one decision on its own, or combine several, and each one you add takes one more decision from the LLM. Each has its own class in the package. When the decision model is not confident, the turn can fall back to Express, where the LLM writes the layout as it does without a decision model.

| Decision            | The question                         | SDK class                                  | What changes                                                                                                                                                          |
| :------------------ | :----------------------------------- | :----------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surface decision    | Does this turn need a screen at all? | `DecisionCascadeRouter`                    | On a text-only turn no surface is created and the catalog stays out of the prompt.                                                                                    |
| Component selection | Which components does it need?       | `DecisionCascadeRouter`                    | A smaller [catalog](https://a2ui.org/concepts/catalogs/) goes into the prompt.                                                                                                   |
| Template selection  | How is the screen laid out?          | `DecisionCascadeRouter` and your templates | A template you registered is selected instead of a layout the LLM invents.                                                                                            |
| Optional components | Which optional components appear?    | `GatedTemplateEvaluator`                   | Components marked `a2ui_gate` or `a2ui_variant` in a template are kept or removed.                                                                                    |
| Data binding        | Which value goes in which slot?      | `ToolPointerBinder`                        | Each slot gets a path into the [data model](https://a2ui.org/concepts/data-binding/). The LLM retypes no values.                                                                 |
| Composed            | All five                             | `DecisionCascadeRouter` + `DecisionFormat` | The router makes decisions 1 and 2 before the LLM is called. `DecisionFormat` makes decisions 3 to 5 from a small JSON block the LLM writes with no components in it. |

The content of the screen (the data, the labels and the actions) stays with the LLM in every setup. With a [macro](https://a2ui.org/guides/macros/), the LLM can write only the parameters, such as an order ID, and your server code fetches the data and fills in the components.

The diagram below shows the [Express](https://a2ui.org/concepts/inference-formats/) block an LLM writes for "Where is my order A-1042?", with each token marked by the decision behind it. Step through it to stack one more strategy at a time: earlier steps stay checked and the strategy each step adds is shown in green. The order is only for the walkthrough, so you can also select any decision by itself. The panel below the diagram says what changes and which class does it.

```mermaid
flowchart LR
  llm(["LLM writes the screen"]) --> msgs["Standard A2UI v1.0 messages"]
  subgraph five["Five decisions inside that generation, each optional"]
    gate["Surface decision: gate:needs_ui"]
    prune["Component selection: prune:*"]
    template["Template selection: route:template"]
    parts["Optional components: gate:component"]
    bind["Data binding: bind:target:slot"]
  end
  llm --- five
  router(["DecisionCascadeRouter"]) -.->|"any of"| gate & prune & template
  gte(["GatedTemplateEvaluator"]) -.-> parts
  tpb(["ToolPointerBinder"]) -.-> bind
  df(["DecisionFormat: after the LLM replies, one path per turn"]) -.-> template & parts & bind
  all(["All five: DecisionCascadeRouter before the LLM for gate:needs_ui and prune:*, plus DecisionFormat after it"]) -.-> router & df
```

What each step of the diagram means:

- **Express only:** the LLM reads all 18 Basic catalog components and writes the whole Express block. All five decisions are made inside that one generation.
- **+ Surface decision:** `DecisionCascadeRouter` first asks `gate:needs_ui`. If the turn needs no screen, the LLM answers in text and never reads the catalog.
- **+ Component selection:** the router also asks one `prune:*` question per component, so the LLM reads only the components this request needs (4 of 18 here).
- **+ Template selection:** with templates registered, the router also asks `route:template`. The chosen template fixes the layout, so the LLM no longer arranges components.
- **+ Optional components:** `GatedTemplateEvaluator` asks one yes-or-no question for each optional component of the template, such as the "Running late" line.
- **+ Data binding:** `ToolPointerBinder` decides which field of the tool result fills each slot, so the LLM does not retype the values.
- **`DecisionCascadeRouter` + `DecisionFormat`:** the router asks `gate:needs_ui` and the `prune:*` questions before the LLM is called. Pass it your templates so it can tell the turns a template fits from the rest. A turn that needs no screen gets a text answer, and a turn no template fits goes to Express with only the components it needs, or with the full catalog when pruning cannot narrow them. On the other turns the LLM writes only a `DecisionBlock` with the content, and `DecisionFormat` picks the template, its optional components and the bindings.

The steps add the strategies in order only to show the full picture. At every step, a turn the decision model is not sure about can fall back to Express.

## Combine the strategies you need

Start from the situation you are in, and add a strategy for each row that applies. The strategies run at different moments of a turn.

| Your situation                                                                                | Strategy                                                                                                                       | When it runs                                                  |
| :-------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------ |
| The LLM writes screens, and you want it to skip turns that need none or read fewer components | [`DecisionCascadeRouter`](#route-turns-with-decisioncascaderouter)                                                             | Before the LLM is called                                      |
| You have screen layouts you want reused instead of rewritten each turn                        | [`DecisionFormat`](#reuse-your-screen-layouts-with-decisionformat) (decisions 3 to 5; add `DecisionCascadeRouter` for 1 and 2) | After the LLM replies, in place of the LLM writing the layout |
| Your agent answers only in plain text, and you want cards next to its replies                 | [`ProseSurfaceUpgrader`](#add-cards-to-a-plain-text-agent-with-prosesurfaceupgrader)                                           | After the agent's plain-text reply                            |
| A form needs a check that takes judgment, such as "is this agenda about the launch?"          | [A decision predicate](#check-form-input-with-a-decision-predicate)                                                            | After the screen is shown, when the user edits a field        |
| None of these: you want to ask your own questions                                             | [`ask()`](#connect-your-decision-model)                                                                                        | Whenever your code calls it                                   |

Decision models only choose among the templates, cards, fields and questions you described in advance, and those descriptions are all the decision model reads, so write them as carefully as a catalog. For open-ended requests that need a screen no template covers, keep Express, or keep the Express fallback on.

The sequence below places each strategy in one turn. Every `opt` block is optional: a turn runs only the strategies you added.

```mermaid
sequenceDiagram
    participant User
    participant Agent as Agent server
    participant Model as Decision model
    participant LLM
    participant Renderer
    User->>Agent: Request
    opt DecisionCascadeRouter
        Agent->>Model: Needs a screen? Which template? Which components?
        Model-->>Agent: Tier and the catalogs to prompt with
    end
    Agent->>LLM: Prompt
    LLM-->>Agent: Reply: text, Express or a DecisionBlock
    opt DecisionFormat, when the reply is a DecisionBlock
        Agent->>Model: Which template? Which optional components? Which value in each slot?
        Model-->>Agent: Answers with probabilities
    end
    opt ProseSurfaceUpgrader, when the reply is plain text
        Agent->>Model: Does the reply hold a record? Which card fits?
        Model-->>Agent: A card, or abstain
    end
    Agent->>Renderer: Text and A2UI messages
    opt Decision predicate, when the user edits a field
        User->>Renderer: Types a value
        Renderer->>Agent: callAgentFunction with the value
        Agent->>Model: One yes-or-no question
        Model-->>Agent: P(yes)
        Agent-->>Renderer: agentFunctionResponse: true, false or an error
    end
```

## Install the package

#### Python

```bash
pip install a2ui-agent-experimental
```

The package depends only on `a2ui-core` and `a2ui-agent-sdk`. Its entry points emit a `UserWarning` when used. Set `A2UI_SUPPRESS_EXPERIMENTAL_FEATURE_WARNINGS=1` to silence it.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

## Connect your decision model

Every strategy needs a decision model: something that takes a batch of questions and returns a probability for each possible answer. The examples on this page run offline on a mock decision model. To use a real one, you write a small function that sends each batch to your decision model service. Both are shown below, each asking two questions in one call.

#### Python

`ask()` sends one batch and returns one answer per question. `MockDecisionModel` answers on a keyword heuristic, which is enough to wire your code and tests:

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

The mock has no opinion on the yes-or-no question, which is why it reports 0.5.

A real decision model is any async callable that takes a `DecisionBatch` and returns one `DecisionAnswer` per question. The package ships no network client, so you write the call to your model service. For each question, send its `prompt` and its `candidates()` (`yes` and `no` for a yes-or-no question, the options plus `none` for a choice), then wrap the probabilities you get back with `answer_from_distribution()`, which normalizes them for each question kind:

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

The stand-in scorer splits the probability evenly, so the choice question gives a third each to `order_details`, `refund_form` and `none`. Pass `my_decision_model` anywhere this page passes `MockDecisionModel()`. If your service can answer a whole batch in one request, send the batch in one request instead of one per question.

The A2UI repository has HTTP adapters for the Gemini Decisions API from Google and for [Jev](https://docs.typesafe.ai/) from TypeSafe in [`tools/decision_adapters`](https://github.com/a2ui-project/a2ui/tree/main/tools/decision_adapters). It is an internal package used by the samples and evaluations and is not published on PyPI, but it shows a complete adapter for each service. The Gemini adapter takes the model ID as an argument or from `GEMINI_DECISION_MODEL`, such as `gemini-decision-2`.

The adapters scale each probability with a calibration profile fitted for one model, keyed by backend and model ID, such as `gemini/gemini-decision-2`. Thresholds tuned for one model do not carry over to another, so when you change models, check `gate_threshold`, `min_template_confidence` and the `DecisionFormatConfig` thresholds against labelled turns from your own traffic.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

## Route turns with DecisionCascadeRouter

The router runs before the LLM and asks one batch of questions: does this turn need a screen, which tier fits it, which registered template fits it (when you register templates), and which components it needs. It returns the tier and the catalogs to prompt with. The LLM still writes the screen in Express, with less to read. On a text-only turn it reads no catalog at all. If no template is a confident match, the router returns a catalog tier instead, so the LLM writes the layout as it would without a decision model.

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

For the Basic catalog this batch has 20 questions (`gate:needs_ui`, `route:tier` and 18 `prune:*` questions; this example registers no templates, so there is no `route:template` question) and goes out in one call.

- `decision.tier` is one of `text_only`, `template`, `pruned_catalog`, `full_catalog` or `sandbox_app`, and `decision.catalogs` holds the catalogs to prompt with.
- If no template reaches `template_min_confidence` (0.70 by default), the router returns the next-ranked catalog tier.
- Pass `latency_budget_ms` to `route()` when a turn has a deadline, such as a voice session.
- To skip pruning, for example with a small catalog, set `config=CascadeConfig(max_questions=...)` below the batch size. The router leaves out the `prune:*` questions and returns `full_catalog` instead of `pruned_catalog`.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

## Reuse your screen layouts with DecisionFormat

`DecisionFormat` is an [inference format](https://a2ui.org/concepts/inference-formats/). Under it the LLM no longer writes components. It writes a small JSON block, the `DecisionBlock`, with what to show and what the user can do. The decision model then picks a template, decides its optional components and binds the values. The prompt rules that teach the LLM the block contain no catalog schema, so the prompt stays the same size however many components you have.

It makes decisions 3 to 5: template selection, optional components and data binding. It leaves the first two to `DecisionCascadeRouter`. By default it asks no `prune:*` questions, because the LLM reads no catalog and the template brings its components, and it does not make the surface decision, because the LLM already chose to write a block. To delegate all five, call `DecisionCascadeRouter` with your templates (for example, `templates=BASIC_CATALOG_PRESET.templates`) before the LLM: leave the `DecisionFormat` prompt out of turns it routes to `CascadeTier.TEXT_ONLY`, use `DecisionFormat` on `CascadeTier.TEMPLATE`, and give the LLM `RouteDecision.catalogs` with Express on `CascadeTier.PRUNED_CATALOG` and `CascadeTier.FULL_CATALOG`. Each turn takes one path, described in [When the decision model is not sure](#when-the-decision-model-is-not-sure).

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
    # Scripted answers stand in for a confident decision model.
    # Replace the mock with your decision model.
    model = MockDecisionModel(
        scripted_answers={
            "route:tier": ("template", 0.9),
            "route:template": ("detail", 0.9),
            "fit:preset_sufficient": 0.9,
        }
    )
    fmt = DecisionFormat(
        [BasicCatalog("v1.0")],
        model,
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

The scripted answers pick the `detail` template with confidence above every threshold, so the block takes two decision calls and renders that template without falling back. With unscripted answers, the mock is not sure about any template, and the turn takes one of the other paths described in [When the decision model is not sure](#when-the-decision-model-is-not-sure).

- `BASIC_CATALOG_PRESET` supplies layouts for the [Basic catalog](https://a2ui.org/specification/v1.0-basic-catalog-implementation-guide/). For your own catalog, pass your own `presets`, `templates` or `macros`. Without any, `DecisionFormat` binds the payload directly onto catalog components.
- `default_cascade_config()` sets `max_questions=2` and `needs_ui_threshold=0.0`. Pass your own `cascade_config` in `DecisionFormatConfig` to prune the catalogs handed to `fallback_fn`.
- `SynthesisResult.tier` reports which path a turn took. Switch paths off in `DecisionFormatConfig` with `enable_direct_catalog_binding`, `enable_cache` and `fallback_to_express`, and set the thresholds there too.
- For the Express fallback, the block carries a `fallbackDsl` field (compiled because `fallback_to_express` is on by default), or you pass `fallback_fn`. The default prompt rules do not ask the LLM for `fallbackDsl`, so add it to your prompt if you want that path. With neither, a turn whose template the decision model is not sure about still renders the closest template and sets `SynthesisResult.degraded`. If no path produces a surface, parsing raises `A2uiCompilationError`.

> **Note**
  `A2uiRequestProcessor.parse_response()` calls the parser synchronously, which raises
  `RuntimeError` inside a running event loop such as ADK, A2A or FastAPI. In those, take the parser
  from `fmt.create_parser()` and await `parse_response_async()` as shown above.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

### When the decision model is not sure

For each `DecisionBlock`, `DecisionFormat` takes one path and makes at most two decision calls:

1. A block that sets `delete` removes the surface, with no decision call.
2. If the payload has the same shape as the last turn on this surface, and that turn was a confident template match, the cached layout is reused: only `updateDataModel` is sent, with no decision call.
3. With presets or templates registered, call 1 routes the turn: which template fits, and whether it covers the request. Then:
   - **A template fits:** call 2 answers its optional components and slot bindings.
   - **The request needs components no preset covers:** call 2 binds the payload directly onto catalog components.
   - **No template is a confident match:** the turn falls back (step 5). If you configured no fallback, call 2 still fills the closest template, and the result is marked degraded.
4. With no presets or templates, one decision call binds the payload directly onto catalog components. If that fails, the turn falls back.
5. The fallback compiles the block's `fallbackDsl` Express snippet if it has one, or else calls a fallback generator you supply, usually the LLM. With neither, no surface is produced and the call raises an error.

```mermaid
flowchart TD
    block["DecisionBlock from the LLM"] --> del{"delete set?"}
    del -- yes --> D["deleteSurface<br/>no decision call"]
    del -- no --> cache{"Same payload shape as the last<br/>confident template turn?"}
    cache -- yes --> C["cached: updateDataModel only<br/>no decision call"]
    cache -- no --> reg{"Presets or templates<br/>registered?"}
    reg -- yes --> c1["Call 1: route the turn<br/>and pick a template"]
    c1 -- "a template fits" --> c2["Call 2: optional components<br/>and slot bindings"]
    c2 --> T["template"]
    c1 -- "needs components<br/>no preset covers" --> bind
    c1 -- "not a confident match" --> fb{"Fallback<br/>configured?"}
    fb -- no --> deg["Call 2 on the closest template<br/>template, marked degraded"]
    fb -- yes --> fall
    reg -- no --> bind["Bind the payload onto<br/>catalog components<br/>(one decision call)"]
    bind -- bound --> DB["direct_binding"]
    bind -- failed --> fall{"Fallback"}
    fall -- "block has fallbackDsl" --> X["fallback_dsl:<br/>Express compiles the snippet"]
    fall -- "fallback generator" --> F["fallback_full_catalog or<br/>fallback_pruned_catalog"]
    fall -- neither --> E["Error: no surface"]
```

Every answer carries a probability, and each step has a threshold. The result reports which path ran:

| Path                                               | What ran                                                                                        | Messages                                               |
| :------------------------------------------------- | :---------------------------------------------------------------------------------------------- | :----------------------------------------------------- |
| `template`                                         | A preset or template was selected and bound. Marked degraded when it was not a confident match. | `createSurface`, `updateComponents`, `updateDataModel` |
| `direct_binding`                                   | The payload was bound directly onto catalog components.                                         | `createSurface`, `updateComponents`, `updateDataModel` |
| `cached`                                           | The payload had the same shape as the last confident turn, so only the data was sent.           | `updateDataModel`                                      |
| `fallback_dsl`                                     | The block's `fallbackDsl` Express snippet was compiled.                                         | `createSurface` with the components inline             |
| `fallback_full_catalog`, `fallback_pruned_catalog` | Your fallback generator wrote the screen, usually by calling the LLM.                           | Whatever your generator returns                        |
| `delete`                                           | The block removed the surface.                                                                  | `deleteSurface`                                        |

A turn that falls back costs the same as an Express turn. The decision path does not have to cover every request to be worth adding.

## Add cards to a plain-text agent with ProseSurfaceUpgrader

The upgrader runs after an agent that only writes plain text has replied, so the agent's prompt does not change. One decision call asks two questions: does the reply hold concrete record values (`gate:has_structured_content`), and which registered card template fits (`select:template`)? An extractor then copies each field the template needs out of the reply. If any check fails, the upgrader abstains and the user sees the text alone. It never invents a value: every required field must appear in the reply.

The diagram shows the three outcomes. The probabilities are illustrative; the reasons are the ones the package returns.

```mermaid
flowchart LR
  reply(["LLM reply in plain text"]) --> batch
  subgraph batch["One DecisionBatch"]
    g["gate:has_structured_content >= gate_threshold"] --> s["select:template >= min_template_confidence"]
  end
  s --> ex["FieldExtractor fills each TypedFieldSpec"]
  ex -->|"all required fields grounded"| card["ProseUpgradeResult.messages: a companion surface"]
  g -->|"below threshold"| none["abstained=True, prose only"]
  s -->|"none or low confidence"| none
  ex -->|"missing, truncated or ungrounded"| none
```

What each outcome in the diagram means:

- **Surface created:** both questions pass and the template is `order_details`. The extractor finds `/orderId`, `/status` and `/estimatedDelivery` in the reply. The result holds `createSurface` and `updateDataModel` messages, and the user sees a card under the text.
- **Abstained at the gate:** the reply is general guidance with no record values. The gate answer is below the threshold, so the upgrader abstains with the reason `structured-content gate 0.040 below gate_threshold 0.500`. The extractor never runs.
- **Abstained on a missing field:** both questions pass, but the reply never gives the order number, which the template requires. The upgrader abstains with `missing field '/orderId'`.

#### Python

Register a `ProseTemplateSpec` for each card: an Express surface plus a `TypedFieldSpec` for each value it shows. Then pass each reply to `upgrade()`:

```python
import asyncio

from a2ui.agent import to_message_dicts
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.experimental.decision import ExpressSurfaceSpec, MockDecisionModel
from a2ui.experimental.decision.prose import (
    DeterministicMockExtractor,
    FieldType,
    ProseSurfaceUpgrader,
    ProseTemplateSpec,
    TypedFieldSpec,
)

ORDER_CARD = ProseTemplateSpec(
    id="order_details",
    description="The status of one order: its number, status and delivery date.",
    surface=ExpressSurfaceSpec(
        id="order_details",
        description="Order status card",
        dsl="root = Card(Column([Text($/orderId), Text($/status), Text($/estimatedDelivery)]))",
    ),
    fields=(
        TypedFieldSpec("/orderId", FieldType.TEXT, "The order number"),
        TypedFieldSpec("/status", FieldType.TEXT, "The order status"),
        TypedFieldSpec("/estimatedDelivery", FieldType.TEXT, "The delivery date"),
    ),
)

async def main() -> None:
    upgrader = ProseSurfaceUpgrader(
        # Replace both mocks with your decision model and field extractor.
        MockDecisionModel(
            scripted_answers={
                "gate:has_structured_content": 0.93,
                "select:template": ("order_details", 0.88),
            }
        ),
        DeterministicMockExtractor(
            {"/orderId": "A-1042", "/status": "shipped", "/estimatedDelivery": "Dec 14"}
        ),
        transport_catalogs=[BasicCatalog("v1.0")],
        templates=[ORDER_CARD],
    )
    # The plain-text reply your agent already sends.
    reply = "Your order A-1042 shipped on Dec 9 and should arrive on Dec 14."
    result = await upgrader.upgrade(reply, surface_id="order")
    print("abstained:", result.abstained)
    print("template:", result.template_id)
    print("data:", dict(result.extracted_data))
    for message in to_message_dicts(result.messages):
        print("message:", next(k for k in message if k != "version"))

asyncio.run(main())
```

```text title="Output"
abstained: False
template: order_details
data: {'orderId': 'A-1042', 'status': 'shipped', 'estimatedDelivery': 'Dec 14'}
message: createSurface
message: updateDataModel
```

- Send `result.messages` to the renderer next to the text reply. When `result.abstained` is true, `result.reason` says which check stopped it, and there are no messages.
- For a real extractor, `StructuredOutputExtractor` wraps any async structured-output call `(prompt, response_schema, timeout_seconds) -> dict`, so you can use the LLM client you already have.
- `gate_threshold` (0.5) and `min_template_confidence` (0.65) are constructor arguments. `ExtractionThresholds` sets how confident and grounded each field must be.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

See it running in the [Card Dealer sample](#card-dealer-add-cards-to-a-plain-text-agent).

## Check form input with a decision predicate

Some form checks need judgment, such as "is this meeting agenda about the product launch?" A decision predicate answers one such yes-or-no question on the agent. The component declares a [check](https://a2ui.org/concepts/actions-and-functions/) that calls a function by name. The renderer has no local implementation, so it sends a `callAgentFunction` message with the field's value, and the agent answers with `agentFunctionResponse`: `true`, `false` or an error. The question text stays on your server, and a per-session rate limit stops a busy form from running up your model bill.

The diagram shows the three possible responses. The probabilities are illustrative; the message shapes, error codes and texts are the protocol's and the package's own.

```mermaid
sequenceDiagram
  participant R as Renderer
  participant A as Agent: AgentFunction agenda_on_topic
  participant D as Decision model
  R->>A: callAgentFunction {"@call": "agenda_on_topic", args: {value}}
  A->>A: max_input_length, SessionRateLimiter(session_id)
  alt within quota
    A->>D: DecisionBatch(state=value, one yes-or-no question)
    D-->>A: P(yes)
    A-->>R: agentFunctionResponse {value: P(yes) >= 0.5}
  else over quota
    A-->>R: agentFunctionResponse {error: RATE_LIMITED}
  end
```

What each response in the diagram means:

- **`value: true`:** the renderer sends `callAgentFunction` for `agenda_on_topic` with the field's value. The agent checks the length and the session's rate limit, asks `predicate:agenda_on_topic`, and replies with `value: true`. The check passes.
- **`value: false`:** the same call for an off-topic agenda gets `value: false`. The field shows the check's message, and a button with the same check is disabled.
- **`RATE_LIMITED` error:** the session has made more calls than the limit allows (10 per minute by default), so the agent refuses the call before the decision model runs.

#### Python

Describe each predicate with a `NamedPredicateSpec`, turn the specs into agent functions with `build_predicate_agent_functions`, attach them to your catalog, and serve calls through `RendererToAgentMessageProcessor`:

```python
import asyncio
import json

from a2ui.core.basic_catalog import BasicCatalog
from a2ui.experimental.decision import MockDecisionModel
from a2ui.experimental.decision.rpc import (
    NamedPredicateSpec,
    SessionRateLimiter,
    build_predicate_agent_functions,
)
from a2ui.rpc import RendererToAgentMessageProcessor

AGENDA_ON_TOPIC = NamedPredicateSpec(
    name="agenda_on_topic",
    question_prompt="Is this meeting agenda about the product launch?",
)
rate_limiter = SessionRateLimiter()  # Share one limiter across requests.

async def main() -> None:
    functions = build_predicate_agent_functions(
        # Replace the mock with your decision model.
        MockDecisionModel(scripted_answers={"predicate:agenda_on_topic": 0.91}),
        [AGENDA_ON_TOPIC],
        session_id="session-123",  # The verified session of this request.
        rate_limiter=rate_limiter,
    )
    catalog = BasicCatalog("v1.0").copy_with(agent_functions=functions)
    processor = RendererToAgentMessageProcessor([catalog])

    # What the renderer sends when the field's check runs.
    message = {
        "version": "1.0",
        "callAgentFunction": {
            "surfaceId": "meeting",
            "functionCallId": "chk_7",
            "callFunction": {
                "@call": "agenda_on_topic",
                "catalogId": catalog.catalog_id,
                "args": {"value": "Launch review: timeline, owners, go or no-go"},
            },
        },
    }
    result = await processor.process_message(message)
    for reply in result.replies:
        print(json.dumps(reply.model_dump(by_alias=True, exclude_unset=True)))

asyncio.run(main())
```

```text title="Output"
{"version": "1.0", "agentFunctionResponse": {"functionCallId": "chk_7", "value": true}}
```

- The answer is `true` when P(yes) is at least 0.5.
- Key the rate limiter on the verified session of the request, never on a `surfaceId` from the renderer. `SessionRateLimiter` allows 10 calls per 60 seconds by default. A refused call returns the error code `RATE_LIMITED`, and a decision model failure returns `EXECUTION_ERROR` with a fixed message, so no details leak.
- The function's schema accepts only a string `value`. If a surface you validate binds the check's argument with `{"@path": ...}`, declare the function with a schema that also accepts a path, as the Typeahead sample does.

#### TypeScript

Decision models are not available in the TypeScript Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

#### Dart

Decision models are not available in the Dart Agent SDK yet. The `a2ui-agent-experimental` package is Python only.

See it running in the [Typeahead sample](#typeahead-build-a-screen-while-the-user-types).

## Run the samples

Two samples in the [A2UI labs repository](https://github.com/a2ui-project/labs) run these strategies end to end. Each one starts without an API key on a labelled keyword stand-in (`RuleStandIn`) and switches to a real decision model when you set `DECISION_BACKEND`. With `DECISION_BACKEND=gemini`, set `GEMINI_DECISION_MODEL=gemini-decision-2` to run on Gemini Decision 2. The recordings below were captured on `gemini-decision-2`. The trace panel on the right of each recording lists every decision call with its question id and probability. To run them yourself, step by step or from one prompt to your coding agent, see the [Decision Models Quickstart](https://a2ui.org/quickstart/decision-models/).

### Typeahead: build a screen while the user types

[Typeahead](https://github.com/a2ui-project/labs/tree/main/samples/typeahead) assembles a meeting card from what the user types, with no LLM call until it needs the Express fallback. It combines `DecisionCascadeRouter`, `ToolPointerBinder`, `GatedTemplateEvaluator`, a decision predicate and the Express fallback.

What happens in the recording:

1. **`Schedule a meeting`:** the router answers `gate:needs_ui` yes and `route:template` with the `meeting` template, so the card appears with empty fields.
2. **`…with Priya Tuesday at 3pm for 30 min on video`:** the template is locked, so later keystrokes skip the router. `ToolPointerBinder` fills each slot (`bind:…:who`, `…:day`, `…:time`, `…:length`) and `GatedTemplateEvaluator` answers `gate:video_row` yes, which shows the video row.
3. **Agenda `Team offsite ideas`, then `Launch checklist review`:** the `TextField` check calls `agenda_on_topic` on the server. The first agenda gets `false` and keeps **Send invite** disabled. The second gets `true` and enables it.
4. **`What is the baggage fee?`:** the router answers `gate:needs_ui` no. The card is removed and the reply stays text.
5. **`Split a $120 dinner bill between 4 friends`:** no template fits, so the router keeps 10 of the 18 Basic catalog components (`prune:*`). An LLM then writes the screen in Express with that smaller catalog.

Where each strategy is in the code:

| Strategy                                                               | File                                                                                                                              |
| :--------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| Router, templates and the predicate definition                         | [`server/surfaces.py`](https://github.com/a2ui-project/labs/blob/main/samples/typeahead/server/surfaces.py)                       |
| `DecisionCascadeRouter`, `ToolPointerBinder`, `GatedTemplateEvaluator` | [`server/pipeline.py`](https://github.com/a2ui-project/labs/blob/main/samples/typeahead/server/pipeline.py)                       |
| `build_predicate_agent_functions` and the function endpoint            | [`server/rpc_validation.py`](https://github.com/a2ui-project/labs/blob/main/samples/typeahead/server/rpc_validation.py)           |
| Express fallback                                                       | [`server/fallback.py`](https://github.com/a2ui-project/labs/blob/main/samples/typeahead/server/fallback.py)                       |
| Lit client and trace panel                                             | [`client/src/typeahead-shell.ts`](https://github.com/a2ui-project/labs/blob/main/samples/typeahead/client/src/typeahead-shell.ts) |

### Card Dealer: add cards to a plain-text agent

[Card Dealer](https://github.com/a2ui-project/labs/tree/main/samples/card-dealer) keeps an existing chat agent's prompt unchanged and runs `ProseSurfaceUpgrader` after each reply.

What happens in the recording:

1. **Live Chat, `Where is my order ORD-8492?`:** the agent replies in text. `gate:has_structured_content` passes, `select:template` picks `order_details`, and the extractor grounds each field in the reply, so an order card appears under the text.
2. **Live Chat, `How should I debug high CPU on Linux?`:** the reply is advice, not a record. The gate answer is below `gate_threshold`, so `upgrade()` abstains and the reply stays text.
3. **Direct Prose:** pasted replies go through the same upgrader. An order reply gets the `order_details` card, and a ski resort reply gets the `resort_status` card.

Where each part is in the code:

| Part                                                       | File                                                                                                              |
| :--------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `ProseSurfaceUpgrader` setup and the call after each reply | [`server/upgrader.py`](https://github.com/a2ui-project/labs/blob/main/samples/card-dealer/server/upgrader.py)     |
| `ProseTemplateSpec` and `TypedFieldSpec` for each card     | [`server/templates.py`](https://github.com/a2ui-project/labs/blob/main/samples/card-dealer/server/templates.py)   |
| `FieldExtractor` implementations                           | [`server/extractors.py`](https://github.com/a2ui-project/labs/blob/main/samples/card-dealer/server/extractors.py) |
| The unmodified plain-text agent                            | [`server/chat_agent.py`](https://github.com/a2ui-project/labs/blob/main/samples/card-dealer/server/chat_agent.py) |

Each sample's README lists its prerequisites, the `./run.sh` launcher and the inputs used in the recording.

## Latency and evaluation

The [Typeahead sample](https://github.com/a2ui-project/labs/tree/main/samples/typeahead) reports the latency of one decision batch with a median of six questions, over 30 batches per model:

| Decision model      | Median | 95th percentile |
| :------------------ | -----: | --------------: |
| Jev (`jev-1.14.0`)  | 117 ms |          211 ms |
| `gemini-decision-2` | 289 ms |          461 ms |

Jev is faster on this benchmark for simple workloads. For larger catalogs and requests that include media, `gemini-decision-2` is preferred because it accepts up to 262k tokens per request, compared to 64k for Jev, and also supports images, audio, video and PDFs.

These are per-batch figures from the sample's benchmark script, not end-to-end turn times. Timings vary by region and network. To reproduce the Gemini row, run the sample's `scripts/benchmark.py` with `DECISION_BACKEND=gemini` and `GEMINI_DECISION_MODEL=gemini-decision-2`.

The [A2UI evaluation framework](https://github.com/a2ui-project/a2ui/tree/main/eval) also has a `decision` strategy that runs `DecisionFormat` on the project's datasets next to Express, for maintainers comparing the two formats.

## Related pages

- [Inference Formats](https://a2ui.org/concepts/inference-formats/) explains how a format turns model output into A2UI messages.
- [How to Extend the A2UI Agent SDK](https://a2ui.org/guides/extending-the-agent-sdk/) documents the extension points this package is built on.
- [Agent SDK Extensions](https://a2ui.org/ecosystem/extensions/) lists this package and other extensions.
