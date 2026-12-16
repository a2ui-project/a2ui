# Dart and Flutter

The [text-only prototype](../../prototype/README.md) with UI the model
generates through A2UI. One Flutter app, [app](app), is both the agent and the
renderer: it prompts Gemini for A2UI Express, reads the answer with
`a2ui_agent` as it streams, and renders the surfaces with `a2ui_flutter`.

The app shares [shared_ui](../../prototype/pkgs/shared) with the prototype,
and bundles the same prompt documents through the symlinks in `app/assets`.

## What the model can generate

A question with a few possible answers comes with a `Row` of `Button`s, so the
user taps an answer instead of typing it. A recommendation comes with an
`MdCarousel`, the prototype's `MdCarouselView` as an A2UI component: one card
per product, with a Select button that sends the product name as the user's
message.

The catalog, `https://a2ui.org/samples/simple_chat/catalog.json`, is derived
from the A2UI basic catalog in [app/lib/a2ui.dart](app/lib/a2ui.dart): `Text`,
`Column`, `Row` and `Button` of the basic catalog, plus `MdCarousel`. The same
file holds the instructions that tell the model when to use UI, and `AnswerUi`,
which splits an answer into text, surfaces and errors with the agent SDK's
`StreamedAnswer`.

## Run it

From [app](app):

```bash
flutter run -d chrome --dart-define=GEMINI_API_KEY=$GEMINI_API_KEY
```

A web build made with `--dart-define` holds the API key in plain text. Use it
locally only: never deploy or commit `build/web`.

On macOS, `flutter run -d macos` also reads `GEMINI_API_KEY` from the
environment. In VS Code, use the `simple_chat-dart_flutter` launch
configuration.

```bash
flutter test
```

## How it differs from the prototype

Lines are counted without blank lines and comments, as
[generation.blueprint.md](../../generation.blueprint.md) defines A2UI
complexity.

|                 | Prototype `text_only` | `app` |
| --------------- | --------------------- | ----- |
| Lines in `lib`  | 410                   | 633   |
| Lines in `test` | 497                   | 684   |
| Tests           | 38                    | 44    |

The 223 added lines are [a2ui.dart](app/lib/a2ui.dart) (131 lines: catalog,
component, instructions, `AnswerUi`) and the wiring in `chat_controller.dart`,
`chat_page.dart` and `main.dart`. `gemini.dart` and `prompt.dart` are
unchanged: the model's answers are kept as written, Express blocks included,
so the history needs nothing new.

Like the prototype, the app is a `package:material_ui` app, which the A2UI
basic catalog is built on too, so the A2UI surfaces need no extra theme.
