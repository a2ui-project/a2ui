# Implementation details

What earlier runs of this skill learned. Add to this file when you learn
something the next run should know.

## Opening the draft PR

A PR cannot be opened without a commit, so the first commit on the branch is
the skeleton of the central README, `samples/simple_chat/a2ui/README.md`:
the table of examples with empty cells and an empty `TODO` section per
example. The run fills it in later, so no temporary change is left behind.
Open the PR with `gh pr create --draft`, and put the PR link into the README
in a later commit.

## Where packages are registered

1. Dart and Flutter packages in this repository use `resolution: workspace`,
   so each one must be listed under `workspace:` in the root
   [pubspec.yaml](../../../pubspec.yaml); until it is, `pub get` cannot
   resolve it. The prototype's packages, `prototype/pkgs/text_only` and
   `prototype/pkgs/shared`, are listed there.
2. Node and TypeScript packages must be Yarn workspaces listed in the root
   [package.json](../../../package.json), with the script targets that
   [AGENTS.md](../../../AGENTS.md) requires.

## How the prototype runs

1. Its entry in [.vscode/launch.json](../../../.vscode/launch.json),
   `simple_chat-text_only`, shows how a Flutter app gets `GEMINI_API_KEY` on
   Chrome, where it cannot read the environment: `toolArgs` passes the key
   with `--dart-define`.
2. The prototype bundles the documents of its system prompt as assets through
   symlinks, `assets/blueprints` and `assets/domain`, that point at
   `prototype/blueprints` and `prototype/domain`. The documents are written
   once and never copied. A generated Flutter app can link the same folders;
   an app in another language needs its own way to read them.

## A2UI in a Flutter app

What the dart_flutter example settled, worth copying rather than finding
again:

1. One catalog, derived from the basic catalog with `Catalog.derive`, keeps
   the Express prompt free of `catalogId` arguments: the model writes
   `MdCarousel(...)` like any other component. Deriving drops the basic
   catalog's instructions, so the app writes its own.
2. In the Express prompt a `Button` takes a child component, so the model
   writes `Button(Text("I rent"), action=Event("answer", userMessage="I rent"))`.
3. The basic catalog and the prototype's widgets are both built on
   `package:material_ui`, so the app is a plain `material_ui` `MaterialApp`
   and the surfaces need no extra theme. Only `flutter_markdown_plus` still
   needs `MaterialUiCompatibilityBridge`, as in the prototype's
   `message_bubble.dart`: wrap every `MarkdownBody` in it, the app's own ones
   included.
4. `A2uiRendererCapabilities.forCatalogIds` defaults to protocol v0.9: pass
   `version: A2uiProtocolVersion.v1_0`.
5. A `MessageProcessor` per answer, with `ValidationConfig.relaxed`, lets a
   surface render while its block streams and keeps earlier answers' surfaces
   working.
6. The Express prompt does not say that Markdown may surround the `<a2ui>`
   blocks; the app's instructions say it.

## A2UI in a Vite and React app

1. `basicCatalog.derive({...})` from `@a2ui/web_core/v1_0` gives the same
   one-catalog setup as in Dart; `CatalogConfig` needs the catalog cast
   `as unknown as CatalogApi`.
2. `new MessageProcessor([catalog], onAction, {version: '1.0'})`: the
   version defaults to v0.9.
3. `@a2ui/agent` imports `fs` and `path`; `vite build` warns that it
   externalised them, and the app works because they are only used by
   `CatalogConfig.fromPath` and the skill writer.
4. Vite exposes `GEMINI_API_KEY` from the environment through
   `envPrefix: ['VITE_', 'GEMINI_API_KEY']`, so one launch config serves the
   Flutter and the Vite apps alike.
5. With wireit and `tsc -b`, put `tsBuildInfoFile` under `dist` and set
   `"clean": "if-file-deleted"`, as `typescript/agents/a2ui_agent` does;
   otherwise wireit deletes `dist` and tsc re-emits only changed files.
6. Testing Library does not clean up between vitest tests unless
   `globals: true` is set, as in the React renderer's own config. The
   examples keep globals off and call `afterEach(cleanup)` in
   `tests/setup.ts` instead.

## A2UI with a Python agent and an Angular renderer

1. The servers are stateless: the client posts the whole history and reads
   Server-Sent Events. The agent streams the model's raw text too, so the
   client keeps the answer with its Express blocks for the next request, and
   on resume the agent feeds the partial answer to a new stream first, so a
   block cut by the pause compiles whole.
2. `BasicCatalog("1.0").derive(catalog_id=..., components=[..., ComponentApi(...)], functions=[])`
   and `create_processor({"1.0": {"supportedCatalogIds": [id]}})` mirror the
   Dart setup.
3. The three Angular packages share one `angular.json` at
   `python_angular/`, and `tsconfig.json` maps `@a2ui/angular` to
   `typescript/renderers/angular/dist`, which must be built first. The
   `build` script of each app's workspace therefore calls the `build` of
   `python_angular/`, a wireit script that builds `@a2ui/angular` before the
   apps. A script that runs `ng build` itself fails in CI, where
   `yarn build:all` builds the workspaces in parallel before the library
   exists.
4. `provideA2UI` with `processorOptions: {version: '1.0'}`; a renderer
   service per answer keeps surface ids from clashing. An action prop's
   `value()` is a closure to call.
5. Recording uses `ng serve` (port 4202) with the agent on 8002. One run
   stalled in headless Chromium while the model was still thinking after the
   first prompt; the same flow passed in a headed browser, and a second run
   recorded fine. Record again before looking for a bug.

## Checks before the PR is ready

The examples live under `samples/simple_chat/a2ui`, which no lint or license
ignore pattern covers, so every root check applies to them: the license
headers, the root `analysis_options.yaml` (the Flutter packages have none of
their own, like the prototype's), `eslint.preset.mjs`, pyink and prettier.
`dart fix --apply` in a Flutter package fixes most of what the root analysis
options flag, such as directive order and local variable types.

1. License headers: `scripts/fix_licenses.py` adds the headers that the
   presubmit lint requires, and `--check` lists the files that lack one. It
   needs Python 3.10 or newer.
2. Formatting: `scripts/fix_format.sh`, which writes the fixes.
3. Each Flutter package: `flutter analyze` and `flutter test`.

## Keeping up with the prototype

The generated apps copy the prototype's `gemini.dart` and `prompt.dart` and
adapt its `chat_controller.dart`, `chat_page.dart` and `main.dart`, and the
Flutter app depends on the prototype's `shared` package by path. When the
prototype changes, diff each copied file against the prototype (the package
name is the only expected difference) and port the other changes by hand,
to the TypeScript and Angular ports too. A behavior change in the prototype,
such as a guard against a late tap, belongs in all three examples.

Wireit caches `build` in every package and `test` in the React ones. The
Angular `test:*` scripts declare no `output`, so they always run, and `lint`
does not go through wireit. After editing files it does not list, or to be
sure a check ran, set `WIREIT_CACHE=none` or call the underlying command,
such as `ng test --watch=false --browsers=ChromeHeadless`.

## Videos

1. A recording of the chat flow at phone size runs 50 to 90 seconds and takes
   3 to 5 MB, under GitHub's 10 MB limit for a video in a comment. The
   recorder needs `npm install` in `record-app-video/tools` once per checkout.
2. The upload goes through a browser the assistant controls, which must be
   signed in to GitHub. On a fresh setup, the user has to sign in there once.
