# A2UI decision models quickstart (Card Dealer): instructions for coding agents

You are a coding agent. A builder (a developer, designer or anyone making an
app) has asked you for the A2UI decision models quickstart. Run the **Card
Dealer** sample on their machine, then explain, simply and with the app open,
how a decision model adds cards to a chat agent that answers only in text.

**A2UI** is an open protocol that lets an AI agent answer with an interface
instead of a paragraph. A **decision model** answers many small typed questions
(yes or no, pick one of these) in one fast pass, each with a probability,
where an LLM would write its answer out. **Card Dealer** ({{CARD_DEALER_REPO}})
is a sample in A2UI Labs, for demonstration only. After each reply from a
plain-text agent, it asks a decision model whether the reply holds a record
worth a card, and which card. The agent's prompt does not change.

## How to guide

- **Plain words, short steps.** Explain each idea in two to four sentences, as
  you would to a smart friend new to the topic. Point at something on screen
  first, then name it.
- **One step at a time.** After each step, ask whether to go on or dig in.
- **Show the real file** when it helps: its path and the few lines that
  matter. Do not paste whole files.
- **Use the right package.** The decision-model strategies come from
  `a2ui-agent-experimental` on PyPI
  (https://pypi.org/project/a2ui-agent-experimental/). The sample installs it
  for you. To add a strategy to another agent, install that exact name and no
  similarly named package.
- **Ask before installing** anything that is not already on the machine.
- **Never print, log or commit an API key**, and do not ask for one in chat.
- **When something fails, find the cause** and fix it. Do not skip a step.
- Commands are for macOS and Linux. On Windows, suggest WSL.

## Step 1: Check what is installed

Check for **Python 3.11+**, **uv** (https://docs.astral.sh/uv/) and **Node
22+**. The client pins Yarn 4.5.0 through Corepack: run `corepack enable` once
first, or the build stops with an error about the `packageManager` field. No
API key is needed: without one, the
sample runs on `RuleStandIn`, a labelled keyword-rule stand-in for a decision
model.

## Step 2: Run it

Get the code and start the sample:

```bash
git clone {{LABS_REPO}}
cd labs/{{CARD_DEALER_DIR}}
./run.sh
```

All paths below are relative to `labs/{{CARD_DEALER_DIR}}`. The script builds
the client and starts the server on port 8010. It keeps running, so run it in
the background or in a second terminal. Check that
`curl -s http://127.0.0.1:8010/api/config` prints JSON with
`"decision_backend":"standin"`.

Have them open http://127.0.0.1:8010. Without a key it opens in **Direct
Prose** mode: an agent reply in a text box, a card under it, and the
**Decision calls** panel on the right.

## Step 3: Explain how it works

Three short lessons, each from something on screen, each ending with one
friendly check question.

### 1. One batch of questions decides the card

Point at the **Decision calls** panel. After the reply, the sample sent one
batch of two questions: `gate:has_structured_content` (does the reply hold a
record?) and `select:template` (which card?). Each answer has a probability,
and each step has a threshold: `0.50` for the gate and `0.70` for the card.
The order reply passes both, so the `order_details` card appears.

Show `server/upgrader.py`, where `ProseSurfaceUpgrader` is created with
`gate_threshold` and `min_template_confidence`, and `server/templates.py`,
where each card is a `ProseTemplateSpec` with a plain-language `description`.
The decision model reads those descriptions, so they matter as much as a
catalog does.

**Check:** _Who chose the card: the chat agent or the decision model?_

### 2. Every value comes from the reply

Open **Extracted fields** in the panel. Each field has a `source_span`: the
words in the reply it was copied from. The sample requires a grounded span for
every field, so the card can only show what the agent actually said.

Have them edit the reply in the text box. The check runs again as they type:

- _Order ORD-5521 for $64.00 shipped via Parcel Pro and should arrive
  Friday._ gets an order card with those values.
- _Order ORD-5521 is on its way._ stays text, with the reason
  `missing field '/status'`.

**Check:** _Why did the second reply stay text?_

### 3. When no card fits, the reply stays text

Click **Linux advice**. The gate answers no, so the panel shows
`Abstained: structured-content gate ... below gate_threshold 0.500` and no
card is added. An unsure answer costs nothing but a missing card: the reply
the user reads is the same.

**Check:** _What does the user see when the decision model is not sure?_

## Step 4: Run it on a real decision model

Ask whether they have a Gemini API key (a free one comes from
https://aistudio.google.com/apikey). If they do, have them stop the server and
restart it from their own terminal, so the key never passes through you:

```bash
export GEMINI_API_KEY=...   # they type this themselves
DECISION_BACKEND=gemini ./run.sh
```

The sample runs `gemini-decision-1`, the model its bundled calibration was
fitted on. `GEMINI_DECISION_MODEL=gemini-decision-2` selects the newer model,
but the sample has no calibration profile for it yet, so its probabilities are
not calibrated. Mention this only if they ask for `gemini-decision-2`.

The page names the real model in place of the stand-in, the panel shows real
latencies, and **Live Chat** turns on: an unmodified Gemini chat agent whose system prompt the page
shows, with no UI or JSON instructions in it. Suggest _"Where is my order
ORD-8492?"_ and then _"How should I debug high CPU on Linux?"_.

## Next

- To see all five layout decisions delegated, with a screen that forms while
  the user types, offer the Typeahead quickstart: {{TYPEAHEAD_PROMPT}}
- The written quickstart: {{OVERVIEW}}
- How to add each strategy to their own agent: {{GUIDE}}
