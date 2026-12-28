# Text-only chat

A Flutter chat where a Gemini model guides the user to a product, answering in
Markdown. See [text-only-chat.md](blueprints/text-only-chat.md) for what it
does, and its [States](blueprints/text-only-chat.md#states) section for the
buttons in each state.

## Prompt

Build the Flutter app in [pkgs/text_only](pkgs/text_only), as described in
[blueprints/text-only-chat.md](blueprints/text-only-chat.md).

Reuse components from [shared_ui](pkgs/shared).

Call the Gemini REST streaming API with the http package.

Write a short README: what the app does, how to run and test it, what prompt was used.

## Run it

From [pkgs/text_only](pkgs/text_only):

```bash
flutter run -d chrome --dart-define=GEMINI_API_KEY=$GEMINI_API_KEY
```

A web build made with `--dart-define` holds the API key in plain text. Use it
locally only: never deploy or commit `build/web`.

On macOS, `flutter run -d macos` also reads `GEMINI_API_KEY` from the
environment.

In VS Code, use the `simple_chat-text_only` launch configuration.

```bash
flutter test
```
