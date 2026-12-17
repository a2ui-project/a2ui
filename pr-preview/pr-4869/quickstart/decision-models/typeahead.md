# Typeahead Walkthrough

> Run the Typeahead sample from A2UI Labs, where decision models build a meeting card while the user types, then learn each decision it delegates from what is on screen.

Canonical URL: https://a2ui.org/quickstart/decision-models/typeahead/

Typeahead builds a meeting card from what the user types, one decision at a
time, and shows every question it asks a [decision
model](/guides/decision-models/) beside the card. Run it first, then
read the lessons with it open: each one starts from something on screen. The
sample is [samples/typeahead](https://github.com/a2ui-project/labs/tree/main/samples/typeahead)
in A2UI Labs.

## Run it

You need **Python 3.12+**, [uv](https://docs.astral.sh/uv/) and **Node 22+**
with npm. No API key is needed: without one, the sample runs on
`RuleStandIn`, a labelled keyword-rule stand-in for a decision model.

1. Get the code and start the sample:

   ```bash
   git clone https://github.com/a2ui-project/labs
   cd labs/samples/typeahead
   ./run.sh --no-extract
   ```

   The script installs the server, builds the client and starts the server on
   port 8010. Leave it running. `--no-extract` finds the values in what you
   type with regular expressions. Plain `./run.sh` uses a small local model
   for that instead, and downloads PyTorch and a model checkpoint on first run.

2. Open http://127.0.0.1:8010. The request box is at the top, the card appears
   on the left, and the **Decision calls** panel on the right lists every
   question, its answer and its probability.

Type each input below into the request box, in order. **Play example** runs
the same inputs for you.

## The gate: does this need a screen?

Type `Sched`. The panel shows one batch of 21 questions. `gate:needs_ui`
answers no and `route:template` answers `none`, so the page says plain text is
enough. Now type `Schedule a meeting`: the gate answers yes, `route:template`
picks the `meeting` template, and an empty meeting card appears.

This batch comes from `DecisionCascadeRouter`, created in
[`server/pipeline.py`](https://github.com/a2ui-project/labs/blob/main/samples/typeahead/server/pipeline.py)
with the sample's templates and the thresholds in a `CascadeConfig`. It makes
the first two decisions, whether to show a screen and which components to
use, before any LLM is called. See [Route turns with
DecisionCascadeRouter](/guides/decision-models/#route-turns-with-decisioncascaderouter).

## Binding: where does each value go?

Finish the sentence:
`Schedule a meeting with Priya Tuesday at 3pm for 30 min on video`. The card
fills in as you type, and the panel says **router skipped** with 6 questions:
once the template is locked, later keystrokes go straight to the slots. Each
**Binding** row, such as `bind:…:MeetingCard:who` answering `Priya`, is the
decision model choosing the value for one slot.

The binder is `ToolPointerBinder`, also in `server/pipeline.py`. The card is a
server-side `@macro` called `MeetingCard`, defined in
[`server/surfaces.py`](https://github.com/a2ui-project/labs/blob/main/samples/typeahead/server/surfaces.py),
and the binder fills its arguments. The LLM does not write the card or its
values.

## Gated parts: which optional sections show?

Look at the **Video** row on the card and the **Gated part** row in the panel.
`gate:video_row` answers yes because you typed _on video_. While you were
typing `Schedule a meeting`, the same question answered no and the row was
hidden.

The evaluator is `GatedTemplateEvaluator`. The template, a `GatedTemplateSpec`
built in `server/surfaces.py`, marks the video row as optional, and one
question decides it. The rest of the layout is fixed by the template, so it
cannot drift from your design.

## A check on what the user typed

Type `Team offsite ideas` into the card's **Agenda** field. The field says
Priya is only taking launch topics this week, **Send invite** stays disabled,
and the panel shows `predicate:agenda_on_topic` answering no. Now type
`Launch checklist review`: the check passes and **Send invite** is enabled.

The field's check calls a function on the server, built with
`build_predicate_agent_functions`. The question about the agenda lives only in
`server/surfaces.py`. The browser sends the text and gets back yes or no, so
users cannot see or change the rule. See [Check form input with a decision
predicate](/guides/decision-models/#check-form-input-with-a-decision-predicate).

## When no screen is needed, or no template fits

Type `What is the baggage fee?`. The gate answers no and the card is removed:
a question like this wants a sentence, not a screen.

Then type `Split the dinner bill with Sam`. The gate answers yes, but no
template fits. The `prune:*` questions keep 8 of the 18 components in the Basic
catalog. With a Gemini API key, after a short pause, an LLM writes this screen
in [A2UI Express](/concepts/inference-formats/) using only those 8
components. Without one, the page says the fallback needs a key.

## Probabilities and thresholds

Every answer in the panel has a probability, and the **threshold 0.70** chip
shows the bar it must clear. Below it, the sample takes the safe path: no card,
a hidden row or the Express fallback. Set `DECISION_THRESHOLD` to change it.
The header counts LLM calls: it stays at 0 while a template fits.

## Run it on Gemini Decision 2

Stop the server, then start it with a [Gemini API
key](https://aistudio.google.com/apikey) and the decision model set:

```bash
export GEMINI_API_KEY=...
DECISION_BACKEND=gemini GEMINI_DECISION_MODEL=gemini-decision-2 ./run.sh --no-extract
```

The page names the real model in place of the stand-in, and the panel shows
its probabilities and the latency of each batch. Type the inputs again, or
click **Play example**, and watch the card keep pace with the typing.
`Split the dinner bill with Sam` now gets a screen from the Express fallback.

## Next steps

- [How to Use Decision Models with A2UI](/guides/decision-models/)
  shows how to add each strategy to your own agent, and how `DecisionFormat`
  delegates the layout and every binding after the LLM replies.
- The [Decision Models Quickstart](../) runs Card Dealer, which adds cards to a
  chat agent that only answers in text.
