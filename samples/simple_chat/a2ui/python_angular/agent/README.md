# A2UI chat agent

The [text-only chat server](../text_only/server/README.md) with UI the model
generates through A2UI, for the [Angular renderer](../renderer/README.md).
It is the Python half of the `python_angular` example, and follows the design
of the Dart example's `a2ui.dart`.

## What it adds

1. A catalog of its own, `https://a2ui.org/samples/simple_chat/catalog.json`,
   derived from the A2UI basic catalog with only `Text`, `Column`, `Row` and
   `Button`, plus `MdCarousel`: the prototype's carousel of Markdown cards as
   an A2UI component. The renderer declares the same catalog.
2. The system prompt: the prototype's prompt, then instructions on when to use
   UI (buttons for the options of a question, a carousel for the recommended
   products), then the agent SDK's description of the catalog in the A2UI
   Express format.
3. `A2uiAssistant`, which runs the model's answer through the agent SDK's
   response stream while it streams. The stream of an answer carries the
   text-only events, `thought` and `error`, and:
   1. `{"type": "raw", "text": "..."}`: the answer as the model writes it,
      Express blocks included, so the client can keep it in the history it
      sends back.
   2. `{"type": "text", "text": "..."}`: a run of text between blocks.
   3. `{"type": "a2ui", "messages": [...]}`: the A2UI messages of a compiled
      block, for the renderer.
   4. `{"type": "a2ui_error", "message": "..."}`: a block the SDK rejected;
      the answer goes on after it.

   When the client resumes a paused answer, the partial answer is read again
   first, so that a block the pause cut in two is compiled whole.

Everything else, the Gemini call, the prompt loader and the HTTP service, is
imported from the text-only server package.

## Transport

The agent speaks plain Server-Sent Events, like the text-only server, to keep
the example small and the two servers easy to compare. A2A is the standard
transport for A2UI agents; see the
[Kanban agent](https://github.com/a2ui-project/labs/tree/main/samples/a2ui-kanban/agent) in A2UI Labs for an agent
that uses it.

## Run it

From the repository root:

```bash
export GEMINI_API_KEY=...   # or put GEMINI_API_KEY=... in a .env file
uv run simple-chat-a2ui-agent
```

The agent listens on port 8002. Without a key it still starts, and the
renderer shows a message asking for one.

## Test it

```bash
uv run pytest samples/simple_chat/a2ui/python_angular/agent/tests
```
