# @a2ui/simple-chat-react-shared

React components shared by the simple chat examples in TypeScript, and the chat
logic behind them. A port of the prototype's [shared_ui](../../../prototype/pkgs/shared)
Flutter package.

## Chat logic

- `joinContinuation`: appends a resumed answer to the text it continues.
- `loadGeminiApiKey`: reads `GEMINI_API_KEY`, or `VITE_GEMINI_API_KEY`, from
  the app's `import.meta.env`. Vite exposes `GEMINI_API_KEY` from the
  environment when the app's `vite.config.ts` lists it in `envPrefix`, which
  the apps in this folder do.
- `Listenable` and `useListenable`: state that React components render again
  when it changes.

## Components

- `AnimatedEllipsis`: dots that cycle from one to three, showing that more is
  still coming.
- `ThinkingBox`: a card that shows the tail of the agent's thinking as it
  streams in, driven by a `ThinkingBoxController`.
- `ChatInputPane`: the text field for the next message, with the buttons that
  send it and pause, resume or cancel the answer. The buttons are named `Send`,
  `Pause`, `Resume`, `Cancel` and `Send and resume`.
- `MessageBubble`: one message, as typed for the user and as Markdown for the
  model.
- `Markdown`: Markdown rendered as sanitized HTML, with `@a2ui/markdown-it`.
- `MdCarouselView`: a horizontally scrolling list of Markdown cards, each with
  a 'Select' button.
- `ChatLayout`: the frame of a chat page, with the messages pinned to the
  newest one and the input under them. Links in the chat open in a new tab.

The styles are in [styles.css](styles.css); an app imports
`@a2ui/simple-chat-react-shared/styles.css` once.

## Develop

From the repository root, after `yarn install`:

```bash
yarn workspace @a2ui/simple-chat-react-shared build
yarn workspace @a2ui/simple-chat-react-shared test
yarn workspace @a2ui/simple-chat-react-shared lint
```
