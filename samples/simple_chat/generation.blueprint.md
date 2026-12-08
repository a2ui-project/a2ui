# Generated examples

This document explains how an agent should generate A2UI examples based on
[text-only simple chat](./text_only/README.md).

## Deliverables

The generated examples should be delivered as a pull request for this repository, that:

1. Refreshes content of the folder 'generated'.
2. Makes sure [launch.json](../../.vscode/launch.json) contains configuration to run every A2UI app in this folder.
3. Links issues that were created to report the problems, noticed in the process.
4. Links video demos for each generated A2UI application as comments on the PR.

## Technologies and packages

The following technologies should be covered:

| Directory      | Agent      | Renderer      |
| -------------- | ---------- | ------------- |
| dart_flutter   | Dart       | Flutter, web  |
| ts_react       | TypeScript | React, js     |
| python_angular | Python     | Angular       |

Each technology directory should contain:

1. Packages `shared` and `text_only` if the original ones cannot be used, because of
language difference.
2. Package `app` for the-same-process agent and renderer or `agent` and `renderer` when they are in different processes.
3. README.md that explains the steps to run the app.

## Central README









## Context

The agent that generates the examples should use the entire content of this repository, except previous versions of the generated examples.

## Quality of the generated examples

- not full catalog
- express format
- 1.0
- delta for code lines

