# Simple chat in Python and Angular

The [simple chat](../../generation.blueprint.md) with a Python agent and an
Angular renderer, generated from the Flutter
[prototype](../../prototype/README.md). The agent and the renderer run in
different processes, so this directory has four packages:

1. [shared](shared/README.md): the Angular UI shared by the two clients, a
   port of the prototype's `shared_ui`.
2. [text_only](text_only/README.md): the text-only chat as a Python
   [server](text_only/server/README.md) and an Angular
   [client](text_only/client/README.md), the starting point that A2UI is
   added to.
3. [agent](agent/README.md): the Python A2UI agent, the text-only server
   with the A2UI agent SDK reading the UI out of the model's answers.
4. [renderer](renderer/README.md): the Angular A2UI client, the text-only
   client with an A2UI renderer showing that UI.

The agent and the renderer speak plain Server-Sent Events, like the text-only
pair, so the two pairs stay easy to compare; A2A is the standard transport for
A2UI agents.

## Run the A2UI chat

From the repository root, in two terminals:

```bash
export GEMINI_API_KEY=...   # or put GEMINI_API_KEY=... in a .env file
uv run simple-chat-a2ui-agent
```

```bash
yarn install
yarn workspace @a2ui-samples/simple-chat-renderer start
```

Then open http://localhost:4202. The agent listens on port 8002, and the dev
server proxies `/chat` to it. In VS Code, the `simple_chat-python_angular-agent`
and `simple_chat-python_angular-renderer` launch configurations do the same.

## Run the text-only chat

The same, with `uv run simple-chat-text-only` (port 8001) and
`yarn workspace @a2ui-samples/simple-chat-text-only-client start`
(http://localhost:4201).

## Test, lint and format

Python, from the repository root:

```bash
uv run pytest samples/simple_chat/generated/python_angular/text_only/server/tests samples/simple_chat/generated/python_angular/agent/tests
```

Angular, every package or one of them:

```bash
yarn workspace @a2ui-samples/simple-chat-angular test
yarn workspace @a2ui-samples/simple-chat-angular lint
yarn workspace @a2ui-samples/simple-chat-angular format:check
```

The Angular packages are Yarn workspaces in one Angular workspace,
[angular.json](angular.json), whose projects are `shared`,
`text-only-client` and `renderer`.
