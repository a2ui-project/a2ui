# Text-only chat, in React

A React chat where a Gemini model guides the user to a product, answering in
Markdown: the [text-only prototype](../../../prototype/README.md) ported from
Flutter to TypeScript. See
[text-only-chat.md](../../../prototype/blueprints/text-only-chat.md) for what
it does, and its [States](../../../prototype/blueprints/text-only-chat.md#states)
section for the buttons in each state.

The app calls the Gemini REST streaming API with `fetch`, shows the model's
thinking while it waits, and lets the user pause, resume and cancel an answer.
It reuses the components of [shared](../shared).

## Prompt

The system prompt is the prototype's: [conversation.md](../../../prototype/blueprints/conversation.md),
[just_shining.md](../../../prototype/domain/just_shining.md), the landing pages
and the product cards. The documents are read from the prototype's folders at
build time, with `import.meta.glob`, so they are never copied.

## Run it

From the repository root, after `yarn install`:

```bash
GEMINI_API_KEY=... yarn workspace @a2ui/simple-chat-react-text-only dev
```

Vite serves the app on http://localhost:5173. It exposes `GEMINI_API_KEY` from
the environment to the app (`envPrefix` in [vite.config.ts](vite.config.ts));
`VITE_GEMINI_API_KEY`, in the environment or a `.env` file, works too. Without
a key the app shows a message asking for it.

Vite puts the key into the app's code, so a build holds it in plain text. Use
the app locally only: never deploy or commit `dist/`.

In VS Code, use the `simple_chat-ts_react-text_only` launch configuration.

## Test it

```bash
yarn workspace @a2ui/simple-chat-react-text-only test
yarn workspace @a2ui/simple-chat-react-text-only lint
yarn workspace @a2ui/simple-chat-react-text-only build
```

The tests are the prototype's, ported to vitest: the chat controller against
a fake assistant, the Gemini request format, the prompt documents, and the
page with Testing Library.
