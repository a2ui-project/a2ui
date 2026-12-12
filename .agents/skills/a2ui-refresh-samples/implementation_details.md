# Implementation details

What earlier runs of this skill learned. Add to this file when you learn
something the next run should know.

## Opening the draft PR

A PR cannot be opened without a commit, so the first commit on the branch is
the skeleton of the central README, `samples/simple_chat/generated/README.md`:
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

## Checks before the PR is ready

1. License headers: `scripts/fix_licenses.py` adds the headers that the
   presubmit lint requires, and `--check` lists the files that lack one. It
   needs Python 3.10 or newer.
2. Formatting: `scripts/fix_format.sh`, which writes the fixes.
3. Each Flutter package: `flutter analyze` and `flutter test`.

## Videos

1. A recording of the chat flow at phone size runs about 50 seconds and takes
   4 to 5 MB, under GitHub's 10 MB limit for a video in a comment.
2. The upload goes through a browser the assistant controls, which must be
   signed in to GitHub. On a fresh setup, the user has to sign in there once.
