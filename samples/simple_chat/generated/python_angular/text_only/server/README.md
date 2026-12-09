# Text-only chat server

A Python service that streams the answers of a Gemini model to the
[Angular client](../client/README.md). It is the server half of the
[text-only chat](../README.md), ported from the Flutter
[prototype](../../../../prototype/README.md), whose `gemini.dart` and
`prompt.dart` it follows.

## What it does

1. `GET /chat` answers `{"ready": true}` when the server has a Gemini API key,
   so the client can ask for one instead of showing the chat.
2. `POST /chat` takes the whole conversation,
   `{"history": [{"role": "user" | "model", "text": "...", "interrupted": false}]}`,
   and streams the answer as Server-Sent Events. Each event is a JSON object:
   `{"type": "thought", "text": "..."}` for a thought the model had on the way
   to the answer, `{"type": "text", "text": "..."}` for text of the answer, and
   `{"type": "error", "message": "..."}` when the answer fails.
3. The client pauses an answer by closing the request, and resumes it by
   posting the conversation again, with the partial answer as its last message.
   `contents_of` turns the history into Gemini turns and adds a note where an
   answer was paused, so the model continues it or knows it was stopped.

The server keeps no state: the conversation lives in the client.

The system prompt is read at start from the prototype's documents,
`blueprints/conversation.md`, `domain/just_shining.md` and every landing page
and product card under `domain/`, so they are written once and never copied.

## Run it

From the repository root:

```bash
export GEMINI_API_KEY=...   # or put GEMINI_API_KEY=... in a .env file
uv run simple-chat-text-only
```

The server listens on port 8001. Without a key it still starts, and the client
shows a message asking for one.

## Test it

```bash
uv run pytest samples/simple_chat/generated/python_angular/text_only/server/tests
```
