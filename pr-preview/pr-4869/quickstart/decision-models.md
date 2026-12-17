# Decision Models Quickstart

> Run an A2UI Labs sample where a decision model picks the card for a text-only chat agent, from one prompt to your coding agent or in three commands, with no API key.

Canonical URL: https://a2ui.org/quickstart/decision-models/

A [decision model](/guides/decision-models/) answers many small typed
questions in one pass, each with a probability: does this reply need a card,
which card, which value goes in each slot. This quickstart runs a sample where
those answers shape the screen, first with no API key, then on
`gemini-decision-2`.

Pick a sample in the menu, then paste the prompt into your coding agent:

- **Card Dealer** (the default, about two minutes) adds cards to a chat agent
  that only answers in text, without changing its prompt.
- **Typeahead** (a full tour) builds a meeting card while the user types, and
  explains each decision the screen depends on.

Paste one of these prompts into your coding agent:

- **Card Dealer (quick):** `Follow the steps at https://a2ui.org/quickstart/decision-models/agent/card-dealer.md to run the A2UI decision models quickstart with the Card Dealer sample and explain it to me.`
- **Typeahead (full tour):** `Follow the steps at https://a2ui.org/quickstart/decision-models/agent/typeahead.md to run the A2UI decision models quickstart with the Typeahead sample and explain it to me.`

Or follow the [Typeahead walkthrough](/quickstart/decision-models/typeahead/).

> **Note**
  Card Dealer and Typeahead live in A2UI Labs, at
  [samples/card-dealer](https://github.com/a2ui-project/labs/tree/main/samples/card-dealer) and
  [samples/typeahead](https://github.com/a2ui-project/labs/tree/main/samples/typeahead). They use
  the experimental `a2ui-agent-experimental` Python package and are not meant for production use.

## Run Card Dealer yourself

You need **Python 3.11+**, [uv](https://docs.astral.sh/uv/) and **Node 22+**.
No API key is needed: without one, the sample runs on `RuleStandIn`, a
labelled keyword-rule stand-in for a decision model.

1. Get the code and start the sample:

   ```bash
   corepack enable
   git clone https://github.com/a2ui-project/labs
   cd labs/samples/card-dealer
   ./run.sh
   ```

   `corepack enable` lets the client use the Yarn version it pins. The script
   builds the client and starts the server on port 8010. Leave it running.

2. Open http://127.0.0.1:8010. Without a key, the page opens in **Direct
   Prose** mode: an agent reply in a text box, an order card under it, and the
   **Decision calls** panel on the right.

3. Read the panel. After the reply, one batch asked two questions:
   `gate:has_structured_content` (does the reply hold a record?) and
   `select:template` (which card?). Both answers are above their thresholds,
   so the `order_details` card appears. Open **Extracted fields**: each value
   has a `source_span`, the words in the reply it came from.

4. Change the reply and watch the result update as you type:
   - _Order ORD-5521 for $64.00 shipped with Parcel Pro and should arrive
     Friday._ gets an order card with those values.
   - _Order ORD-5521 is on its way._ stays text, with the reason
     `missing field '/status'`: the card can only show what the reply says.
   - Click **Linux advice**. The gate answers no, so the panel shows
     `Abstained` and the reply stays text.

The recording shows the same flow with a Gemini API key: in **Live Chat**, an
unmodified Gemini chat agent answers, and cards appear under the replies that
hold a record.

## Run it on Gemini Decision 2

Stop the server, then start it with a [Gemini API
key](https://aistudio.google.com/apikey) and the decision model set:

```bash
export GEMINI_API_KEY=...
DECISION_BACKEND=gemini GEMINI_DECISION_MODEL=gemini-decision-2 ./run.sh
```

The page names the real model in place of the stand-in, the panel shows real
latencies, and **Live Chat** turns on. The chat agent's system prompt is shown
on the page, with no UI or JSON instructions in it. Try _"Where is my order
ORD-8492?"_, then _"How should I debug high CPU on Linux?"_.

## Take the full tour with Typeahead

Card Dealer delegates two decisions: whether to show a card, and which one.
The [Typeahead walkthrough](/quickstart/decision-models/typeahead/) runs a sample that delegates the layout
decisions one by one while the user types: the gate, the template, each slot, the
optional parts and a check on what the user typed, with an Express fallback
when no template fits.

## Next steps

- [How to Use Decision Models with A2UI](/guides/decision-models/) covers
  each strategy, with setup code for your own agent.
- [Run the samples](/guides/decision-models/#run-the-samples) describes
  what each recording shows, step by step.
- The [decision playground](https://github.com/a2ui-project/labs/tree/main/samples/decision-playground)
  in A2UI Labs runs every strategy behind an ADK agent.
