# Generated examples

This document explains how an agent should generate A2UI examples based on
[text-only prototype](./prototype/README.md).

## Glossary

**A2UI complexity**: in this process, number of lines of code, added to text-only prototype, to enable A2UI.

## Deliverables

The generated examples should be delivered as a pull request, named 'Refresh samples' for this repository, that:

1. Refreshes content of the folder 'generated'.
2. Makes sure [launch.json](../../.vscode/launch.json) contains configuration to run every A2UI app in this folder.
3. Links issues that were created to report the problems, noticed in the process.
4. Links video demos for each generated A2UI application as comments on the PR.
5. Links to the previous auto-generated PR and all other PRs that cshanged the ciontent of the directory `generated`.
6. Table that compare A2UI complexity with numbers from previous PR, for each example.

## Technologies and packages

The following technologies should be covered:

| Directory      | Agent      | Renderer      |
| -------------- | ---------- | ------------- |
| dart_flutter   | Dart       | Flutter, web  |
| ts_react       | TypeScript | React, js     |
| python_angular | Python     | Angular       |

Each technology directory should contain:

1. Packages `shared` and `text_only` if those from prototype cannot be used, because of
language difference.
2. Package `app` for the-same-process agent and renderer or `agent` and `renderer` when they are in different processes.
3. README.md that explains the steps to run the app.

## Central README

The README.md in the directory `generated` should contain:

1. Link to the pull request that generated the examples.
2. List of examples with the following information:
  a. Name of the directory
  b. Link to video comment on PR
  c. Link to the example's README.md
  d. New A2UI complexity, A2UI complexity from previous PR, and delta
  c. Section `TODO` with list of issues found during generation

## Context

The agent that generates the examples should use the entire content of this repository, except previous versions of the generated examples.

## Videos

The videos should be sized as vertical phone, smaller than GitHub limit for a video in a comment.

## Prompt and quality of the generated examples

Steps to generate samples:

0. Create draft PR 'Refresh Samples'.

1. If language is different, create packages `shared` and `text_only` in needed
langauge(s). It is ok to reuse them if they already exist.

2. Generate samples with very simple generic prompt, extended with
references to prototype and other concrete details:

```
Inhance the text-only chat with generated UI using [A2UI Protocol and SDKs](https://github.com/a2ui-project/a2ui).

In addition to components from A2UI SDKs, also use MdCarusel component, from shared_ui, adapted to A2UI as needed.
```

3. Verify quality aganst these criteria:

    a. The samples should not use full catalog, but should select only components that make sense for the application.
    b. The samples should use express format, not JSON.
    c. The samples should use the latest version of A2UI protocol.
    d. A2UI complexity should not increase significantly.

4. In addition, use common sense to detect issues of A2UI SDKs or protocol specifications that impacted quality of the examples, or made it hard to create the examples of good quality. 

5. File the issues on GitHub, and cross-link with the 'Refresh Samples' PR.

6. Re-generate samples, improving their quality if needed.

7. Make the PR ready for review.
