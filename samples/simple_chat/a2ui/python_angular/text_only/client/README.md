# Text-only chat client

The Angular client of the [text-only chat](../README.md): a single page where
the user chats with an assistant that answers in Markdown. It ports the
prototype's [text_only](../../../../prototype/pkgs/text_only) Flutter app, and
talks to the [Python server](../server/README.md) instead of calling Gemini
itself.

## How it works

1. `ChatController` holds the conversation and the answer being written, with
   the idle, streaming and paused states of the prototype's blueprint. It is
   a port of the prototype's `chat_controller.dart`, with Angular signals in
   place of `ChangeNotifier`.
2. `ChatServerAssistant` posts the whole conversation to `/chat` and reads the
   answer's Server-Sent Events. Pausing aborts the request; resuming posts the
   conversation again, with the partial answer as its last message.
3. `ChatPageComponent` lays the messages, the thinking box and the input pane
   out with the [shared components](../../shared/README.md).
4. `App` asks the server whether it has a Gemini API key, and shows a message
   asking for one instead of the chat when it does not.

The dev server proxies `/chat` to the Python server on port 8001
([proxy.conf.json](proxy.conf.json)).

## Run it

From the repository root, with the [server](../server/README.md) running:

```bash
yarn install
yarn workspace @a2ui-samples/simple-chat-text-only-client start
```

Then open http://localhost:4201. In VS Code, use the
`simple_chat-python_angular-text_only-client` launch configuration.

## Test it

```bash
yarn workspace @a2ui-samples/simple-chat-text-only-client test
```
