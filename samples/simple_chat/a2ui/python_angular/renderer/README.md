# A2UI chat renderer

The Angular client of the chat with UI the model generates through A2UI. It is
the [text-only client](../text_only/client/README.md) with an A2UI renderer
added, and talks to the [Python A2UI agent](../agent/README.md).

## What it adds

1. `a2ui.ts` declares the chat's catalog, the same the agent derives:
   `Text`, `Column`, `Row` and `Button` from the A2UI basic catalog, and
   `MdCarousel`, the shared `MdCarouselViewComponent` as a catalog component.
   Pressing Select on a card writes its title to the component's `selected`
   path and fires its `onSelect` action. `AnswerUi` collects the parts of one
   answer: runs of text, surfaces, and errors where a block could not be shown.
2. `ModelAnswerComponent` shows an answer: a bubble per run of text, a surface
   per A2UI block, and a note per rejected block. Each answer has an
   `A2uiRendererService` of its own, so its surfaces keep working after later
   answers, and a surface id reused by mistake clashes with nothing. The
   actions of its surfaces come out as an output.
3. `ChatController` keeps the raw answer, blocks included, for the history it
   sends back, and gives each answer an `AnswerUi` that the agent's `text`,
   `a2ui` and `a2ui_error` events feed. A resumed answer gets a new one,
   because the agent reads the answer again from its start. An action becomes
   the user's next message: its `userMessage`, or else its name and context.
4. `app.config.ts` provides the renderer with the catalog, protocol 1.0 and
   the Markdown renderer.

The dev server proxies `/chat` to the agent on port 8002
([proxy.conf.json](proxy.conf.json)).

## Run it

From the repository root, with the [agent](../agent/README.md) running:

```bash
yarn install
yarn workspace @a2ui-samples/simple-chat-renderer start
```

Then open http://localhost:4202. In VS Code, use the
`simple_chat-python_angular-renderer` launch configuration.

## Test it

```bash
yarn workspace @a2ui-samples/simple-chat-renderer test
```
