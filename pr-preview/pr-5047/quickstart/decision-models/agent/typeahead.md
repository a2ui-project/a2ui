# A2UI decision models quickstart (Typeahead): instructions for coding agents

You are a coding agent. A builder (a developer, designer or anyone making an
app) has asked you for the A2UI decision models quickstart. Run the
**Typeahead** sample on their machine, then explain, simply and with the app
open, how a decision model builds a screen while the user types.

**A2UI** is an open protocol that lets an AI agent answer with an interface
instead of a paragraph. When an LLM writes a screen, it makes five decisions
along the way: whether to show a screen, which components to use, how to lay
them out, which optional parts to include and where each value goes. A
**decision model** answers small typed questions like these (yes or no, pick
one of these) in one fast pass, each with a probability, so the decisions can
be made, seen and tested one by one. **Typeahead** (https://github.com/a2ui-project/labs/tree/main/samples/typeahead) is a
sample in A2UI Labs, for demonstration only: it assembles a meeting card from
what the user types, with no LLM call unless no template fits.

## How to guide

- **Plain words, short steps.** Explain each idea in two to four sentences, as
  you would to a smart friend new to the topic. Point at something on screen
  first, then name it.
- **One step at a time.** After each step, ask whether to go on or dig in.
- **Show the real file** when it helps: its path and the few lines that
  matter. Do not paste whole files.
- **The app is the picture.** Point at what is on their screen. If they are
  lost, link the matching section of the written quickstart:
  https://a2ui.org/a2ui/pr-preview/pr-5047/quickstart/decision-models/#full-tour-typeahead.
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

Check for **Python 3.12+**, **uv** (https://docs.astral.sh/uv/) and **Node
22+** with npm. No API key is needed: without one, the sample runs on
`RuleStandIn`, a labelled keyword-rule stand-in for a decision model.

## Step 2: Run it

Stop any sample still running on port 8010, then get the code and start
Typeahead (reuse an existing `labs` clone if it is already on disk):

```bash
git clone https://github.com/a2ui-project/labs
cd labs/samples/typeahead
./run.sh --no-extract
```

All paths below are relative to `labs/samples/typeahead`. The script installs
the server, builds the client and starts the server on port 8010. It keeps
running, so run it in the background or in a second terminal. Check that
`curl -s http://127.0.0.1:8010/api/health` prints JSON with `"status":"ok"`.

`--no-extract` finds the values in what they type with regular expressions.
Plain `./run.sh` uses a small local model for that instead, which downloads
PyTorch and a model checkpoint on first run. Offer it only if they ask.

Have them open http://127.0.0.1:8010. Point out the request box at the top,
the empty card area on the left and the **Decision calls** panel on the right,
which lists every question, its answer and its probability.

## Step 3: Explain how it works

Six short lessons, in order. Have them type
each input into the request box. Each lesson starts from something on screen
and ends with one friendly check question.

### 1. The gate: does this need a screen?

Have them type `Sched`. The panel shows one batch of 21 questions, and the
first two matter: `gate:needs_ui` answers no and `route:template` answers
`none`, so the page says plain text is enough. Then have them type
`Schedule a meeting`: the gate answers yes, `route:template` picks `meeting`,
and an empty meeting card appears.

That batch came from `DecisionCascadeRouter`, created in `server/pipeline.py`
with the sample's templates and a `CascadeConfig` that sets the thresholds.
It takes the first two decisions, whether to show a screen and which
components, before any LLM is called.

**Check:** _Why did `Sched` get no card?_

### 2. Binding: where does each value go?

Have them finish the sentence:
`Schedule a meeting with Priya Tuesday at 3pm for 30 min on video`. The card
fills in as they type. The panel now says **router skipped** and asks only 6
questions: once the template is locked, later keystrokes go straight to the
slots. Each **Binding** row (`bind:…:MeetingCard:who`, `…:day`, `…:time`,
`…:length`) is the decision model choosing the value for one slot.

That is `ToolPointerBinder` in `server/pipeline.py`. The card is a server-side
`@macro`, `MeetingCard`, defined in `server/surfaces.py`, and the binder fills
its arguments.

**Check:** _Who decided that `Priya` goes in the With field?_

### 3. Gated parts: which optional sections show?

Point at the **Video** row on the card and the **Gated part** row in the panel:
`gate:video_row` answers yes because they typed _on video_. While they were
typing `Schedule a meeting`, the same question answered no and the row was
hidden.

That is `GatedTemplateEvaluator`. The template, built in `server/surfaces.py`
as a `GatedTemplateSpec`, marks the video row as optional, and one question
decides it. Everything else about the layout is fixed by the template, so it
cannot drift.

**Check:** _What decides whether the Video row is shown?_

### 4. A check on what the user typed

Have them type `Team offsite ideas` into the card's **Agenda** field. The field
says Priya is only taking launch topics this week, **Send invite** stays
disabled, and the panel shows `predicate:agenda_on_topic` answering no. Then
`Launch checklist review` passes.

The field's check calls a function on the server. The question about the
agenda lives only in `server/surfaces.py`: the browser sends the text and gets
back yes or no, so users cannot see or change the rule.

**Check:** _Where does the question about the agenda live: in the browser or
on the server?_

### 5. When no screen is needed, or no template fits

Have them type `What is the baggage fee?`: the gate answers no and the card is
removed, because a question like this wants a sentence. Then
`Split the dinner bill with Sam`: the gate answers yes but no template fits.
The panel shows the `prune:*` questions keeping 8 of the 18 components in the
Basic catalog. With a Gemini API key, after a short pause, an LLM writes this
screen in A2UI Express using only those 8 components. Without one, the page
says the fallback needs a key.

**Check:** _What happens when the decision model finds no template that fits?_

### 6. Probabilities and thresholds

Point at the **threshold 0.70** chip and the numbers beside each answer. An
answer below the threshold is treated as not sure, and the sample takes the
safe path: no card, a hidden row or the Express fallback. `DECISION_THRESHOLD`
changes it. The header also counts LLM calls, which stays at 0 while a
template fits.

**Check:** _What does the sample do with an answer below the threshold?_

## Step 4: Run it on a real decision model

Ask whether they have a Gemini API key (a free one comes from
https://aistudio.google.com/apikey). If they do, have them stop the server and
restart it from their own terminal, so the key never passes through you:

```bash
export GEMINI_API_KEY=...   # they type this themselves
DECISION_BACKEND=gemini GEMINI_DECISION_MODEL=gemini-decision-2 ./run.sh --no-extract
```

The page names the real model in place of the stand-in, and the panel shows
its probabilities and the latency of each batch. Have them type the inputs again, or click
**Play example** for the meeting sentence and agendas, and watch the card keep
pace with the typing.
`Split the dinner bill with Sam` now gets a screen from the Express fallback.

## Next

- The written quickstart, with the same lessons: https://a2ui.org/a2ui/pr-preview/pr-5047/quickstart/decision-models/#full-tour-typeahead
- The quicker Card Dealer sample, on the same page, which adds cards to a
  text-only chat agent: https://a2ui.org/a2ui/pr-preview/pr-5047/quickstart/decision-models/
- How to add each strategy to their own agent: https://a2ui.org/a2ui/pr-preview/pr-5047/guides/decision-models/
