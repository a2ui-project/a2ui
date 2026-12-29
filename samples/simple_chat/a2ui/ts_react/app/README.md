# Chat with generated UI, in React

The [text-only chat](../text_only/README.md) with UI the model generates
through [A2UI](https://github.com/a2ui-project/a2ui): the questions come with
their options as buttons, and the recommendation as a carousel of product
cards. The app is both the agent and the renderer: it calls Gemini, reads the
A2UI blocks out of the answer with `@a2ui/agent`, and shows them with
`@a2ui/react`, in one process.

## How A2UI is added

[a2ui.tsx](src/a2ui.tsx) holds the A2UI side:

- The catalog, `https://a2ui.org/samples/simple_chat/catalog.json`, is derived
  from the A2UI basic catalog with only `Text`, `Column`, `Row` and `Button`,
  plus `MdCarousel`, the prototype's carousel of Markdown cards as a custom
  component.
- The model writes [A2UI Express](../../../../../specification/inference_formats/express)
  blocks for protocol v1.0. The system prompt is the prototype's, then
  `uiInstructions`, which say where to use UI, then the agent SDK's description
  of the catalog and the format.
- Each answer gets an `AnswerUi`: a `MessageProcessor` of its own that a
  `StreamedAnswer` feeds as the answer streams, so the answer's text, surfaces
  and errors come out as parts in the order the model wrote them.
- What the user does on a surface comes back as the user's next message: the
  action's `userMessage`, or its name and context.

The rest is the text-only chat, changed where it hands an answer to its
`AnswerUi` and renders the parts.

## Run it

From the repository root, after `yarn install`:

```bash
GEMINI_API_KEY=... yarn workspace @a2ui/simple-chat-react-app dev
```

Vite serves the app on http://localhost:5174. It exposes `GEMINI_API_KEY` from
the environment to the app (`envPrefix` in [vite.config.ts](vite.config.ts));
`VITE_GEMINI_API_KEY`, in the environment or a `.env` file, works too. Without
a key the app shows a message asking for it.

Vite puts the key into the app's code, so a build holds it in plain text. Use
the app locally only: never deploy or commit `dist/`.

In VS Code, use the `simple_chat-ts_react-app` launch configuration.

## Test it

```bash
yarn workspace @a2ui/simple-chat-react-app test
yarn workspace @a2ui/simple-chat-react-app lint
yarn workspace @a2ui/simple-chat-react-app build
```

The tests are those of the text-only chat, plus [a2ui.test.tsx](tests/a2ui.test.tsx):
the prompt describes the pruned catalog in Express, an answer splits into text
and surfaces as it streams, a rejected or unfinished block becomes an error
part, a button sends its `userMessage`, or its name and context when it has none,
and selecting a card sends the product name.
