# Generating the A2UI examples

This document explains how an agent generates the A2UI examples under
[a2ui](./a2ui/) from the [text-only prototype](./prototype/README.md).
The [a2ui-refresh-samples](../../.agents/skills/a2ui-refresh-samples/SKILL.md)
skill does the work this document describes.

## Glossary

**A2UI complexity**: in this process, the number of lines of code added to the
text-only prototype to enable A2UI: the difference in lines of non-test source
between the generated example and the `text_only` package in the same
language, without blank lines, comments, configuration and lockfiles.

## Deliverables

The generated examples are delivered as the refresh PR: a pull request for
this repository, titled `feat(samples): refresh simple_chat examples`, that:

1. Refreshes the content of the folder `a2ui`.
2. Makes sure [launch.json](../../.vscode/launch.json) contains a configuration
   to run every A2UI app in this folder.
3. Links the issues that were created to report the problems noticed in the
   process.
4. Links a video demo of each generated A2UI application, posted as a comment
   on the PR.
5. Links the previous auto-generated PR and all other PRs that changed the
   content of the directory `a2ui`.
6. Contains a table that compares the A2UI complexity of each example with the
   number from the previous PR.

## Technologies and packages

The following technologies should be covered:

| Directory      | Agent      | Renderer     |
| -------------- | ---------- | ------------ |
| dart_flutter   | Dart       | Flutter, web |
| ts_react       | TypeScript | React, js    |
| python_angular | Python     | Angular      |

A Flutter app, in the prototype and in the generated examples, has only the
web and macOS platforms.

Each technology directory should contain:

1. Packages `shared` and `text_only`, if those of the prototype cannot be used
   because of the language difference.
2. Package `app`, when the agent and the renderer run in the same process, or
   packages `agent` and `renderer`, when they run in different processes.
3. A README.md that explains the steps to run the app.

## Central README

The README.md in the directory `a2ui` should contain:

1. A link to the pull request that generated the examples.
2. A list of the examples, with the following information for each:
   1. The name of the directory.
   2. A link to the video comment on the PR.
   3. A link to the example's README.md.
   4. The new A2UI complexity, the A2UI complexity from the previous PR, and
      the delta.
   5. A section `TODO` with the list of issues found during generation.

## Videos

The videos should be sized as a vertical phone, and smaller than the GitHub
limit for a video in a comment, 10 MB. They are recorded with the
[record-app-video](../../.agents/skills/record-app-video/SKILL.md) skill, all
with the same scenario, so the examples can be compared by watching.

## Context

The agent that generates the examples should use the entire content of this
repository, except previous versions of the generated examples.

## Steps and quality of the generated examples

1. Create the refresh PR as a draft, with exactly the title above:
   [pr_lint.yml](../../.github/workflows/pr_lint.yml) accepts only
   conventional titles, and a fixed title lets the next run find this PR.
   Its first commit is the skeleton of the central README,
   `samples/simple_chat/a2ui/README.md` (a PR cannot be opened without a
   commit).
2. If the language differs, create packages `shared` and `text_only` in the
   needed language(s). It is fine to reuse them if they already exist.
3. Generate the samples with a very simple generic prompt, extended with
   references to the prototype and other concrete details:

   ```
   Enhance the text-only chat with generated UI using [A2UI Protocol and SDKs](https://github.com/a2ui-project/a2ui).

   In addition to components from A2UI SDKs, also use the MdCarouselView component from the prototype's shared package, adapted to A2UI as needed.
   ```

4. Verify the quality against these criteria:
   1. The samples should not use the full catalog, but select only the
      components that make sense for the application.
   2. The samples should use the express format, not JSON.
   3. The samples should use the protocol version marked `current` in
      [specification/versions.json](../../specification/versions.json).
   4. A2UI complexity should not increase significantly: an increase over
      the previous PR of more than 15% or more than 50 lines is flagged in
      the PR description for human review.
5. In addition, use common sense to detect issues of the A2UI SDKs or the
   protocol specification that lowered the quality of the examples, or made
   it hard to create examples of good quality.
6. File the issues on GitHub, and cross-link them with the refresh PR. Give
   every issue found this way the labels `P2` and `agent-detected-friction`.
   If an open issue already describes a problem, add the labels to it instead
   of filing a duplicate, but add `P2` only when the issue has no priority
   label (`P0` to `P3`) yet.
7. Re-generate the samples, improving their quality if needed.
8. Make the PR ready for review.
