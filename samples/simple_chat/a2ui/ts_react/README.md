# TypeScript and React

The [text-only prototype](../../prototype/README.md) ported to React, and the
same chat with UI the model generates through A2UI. One Vite app,
[app](app), is both the agent and the renderer: it prompts Gemini for A2UI
Express, reads the answer with `@a2ui/agent` as it streams, and renders the
surfaces with `@a2ui/react`.

| Package                          | What                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| [shared](shared/README.md)       | The prototype's `shared_ui` in React: input pane, bubbles, carousel, thinking box. |
| [text_only](text_only/README.md) | The prototype in React: Markdown answers, pause, resume and cancel.                |
| [app](app/README.md)             | `text_only` with A2UI.                                                             |

The prompt documents are read from `prototype/blueprints` and
`prototype/domain` at build time, never copied.

## What the model can generate

A question with a few possible answers comes with a `Row` of `Button`s, and a
recommendation with an `MdCarousel`, the prototype's carousel of Markdown
cards as an A2UI component whose Select button sends the product name as the
user's message. The catalog, `https://a2ui.org/samples/simple_chat/catalog.json`,
is derived from the A2UI basic catalog in [app/src/a2ui.tsx](app/src/a2ui.tsx):
`Text`, `Column`, `Row` and `Button`, plus `MdCarousel`. The same file holds
the instructions that tell the model when to use UI, and `AnswerUi`, which
splits an answer into text, surfaces and errors with the agent SDK's
`StreamedAnswer`.

## Run it

From the repository root, after `yarn install`:

```bash
GEMINI_API_KEY=... yarn workspace @a2ui/simple-chat-react-text-only dev   # http://localhost:5173
GEMINI_API_KEY=... yarn workspace @a2ui/simple-chat-react-app dev         # http://localhost:5174
```

Vite puts the API key into the app's code, so a build holds it in plain text.
Use the apps locally only: never deploy or commit `dist/`.

In VS Code, use the `simple_chat-ts_react-text_only` and
`simple_chat-ts_react-app` launch configurations.

Each package has the `build`, `lint`, `test` and `format:check` scripts, run
with `yarn workspace <package> <script>`.

## How `app` differs from `text_only`

Lines are counted without blank lines and comments, as
[generation.blueprint.md](../../generation.blueprint.md) defines A2UI
complexity.

|                | `text_only` | `app` |
| -------------- | ----------- | ----- |
| Lines in `src` | 387         | 585   |
| Tests          | 37          | 48    |

The 198 added lines are [a2ui.tsx](app/src/a2ui.tsx) (125 lines: catalog,
component, instructions, `AnswerUi`) and 73 net lines of wiring in
`chat-controller.ts`, `chat-page.tsx` and `main.tsx`. `gemini.ts` and
`prompt.ts` are unchanged.
