# Shared Angular UI

Angular components shared by the two clients of the `python_angular` example,
the [text-only client](../text_only/client/README.md) and the
[A2UI renderer](../renderer/README.md), and the chat logic behind them. They
port the prototype's [shared_ui](../../../prototype/pkgs/shared/README.md)
Flutter package, component for component.

The apps compile the components from source, through the `@simple-chat/shared`
path in the workspace [tsconfig.json](../tsconfig.json), so there is no build
step.

## Chat logic

1. `joinContinuation` appends a resumed answer to the text it continues.
2. `readSse` reads the Server-Sent Events of a response, one JSON payload at
   a time.

## Components

1. `AnimatedEllipsisComponent`: dots that cycle from one to three, showing
   that more is still coming.
2. `ThinkingBoxComponent`: a card that shows the tail of the agent's thinking
   as it streams in, driven by a `ThinkingBoxController`.
3. `ChatInputPaneComponent`: the text field for the next message, with the
   buttons that send it and pause, resume or cancel the answer. The buttons
   are named Send, Pause, Resume, Cancel and "Send and resume".
4. `MessageBubbleComponent`: one message, as typed for the user and as
   Markdown for the model.
5. `MarkdownComponent`: Markdown rendered with `@a2ui/markdown-it`, with links
   that open in a new tab.
6. `MdCarouselViewComponent`: a horizontally scrolling list of Markdown cards,
   each with a Select button, and arrows at the edges that have more to
   scroll.
7. `ChatLayoutComponent`: the frame of a chat page, with the messages pinned
   to the newest one and the input under them.

## Test it

From the repository root:

```bash
yarn workspace @a2ui-samples/simple-chat-shared test
```
