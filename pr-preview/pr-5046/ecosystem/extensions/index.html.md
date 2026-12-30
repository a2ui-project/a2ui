# Agent SDK Extensions

> Packages that extend the A2UI Agent SDK through its public extension points, and how to list your own.

Canonical URL: https://a2ui.org/ecosystem/extensions/

An Agent SDK extension is a package that adds behavior to the A2UI [Agent SDK](https://a2ui.org/concepts/sdks/#agent-sdk) through its public extension points: [inference formats](https://a2ui.org/concepts/inference-formats/), catalog transformers, catalog providers, macros, and message validation. Anyone can build one.

Extensions run on the agent side. They produce standard A2UI [messages](https://a2ui.org/concepts/messages/), so [renderers](https://a2ui.org/concepts/sdks/#renderer-sdk) and client apps need no changes to work with them.

## Extensions

The TypeScript, Python and Dart Agent SDKs each expose inference formats, catalog transformers, catalog providers and message validation, so an extension can target any of them.

#### Python

| Extension                                                                      | Maintainer | Status       | What it adds                                                                                                                                                                      |
| :----------------------------------------------------------------------------- | :--------- | :----------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`a2ui-agent-experimental`](https://pypi.org/project/a2ui-agent-experimental/) | A2UI team  | Experimental | Strategies for building screens with decision models, including the `DecisionFormat` inference format. See [How to Use Decision Models with A2UI](https://a2ui.org/guides/decision-models/). |

#### TypeScript

No extensions for the TypeScript Agent SDK are listed yet. To build one, see [How to Extend the A2UI Agent SDK](https://a2ui.org/guides/extending-the-agent-sdk/).

#### Dart

No extensions for the Dart Agent SDK are listed yet. To build one, see [How to Extend the A2UI Agent SDK](https://a2ui.org/guides/extending-the-agent-sdk/).

> **Note**
  An extension marked Experimental can change or be removed in any release. Check its changelog
  before you upgrade.

## Build an extension

[How to Extend the A2UI Agent SDK](https://a2ui.org/guides/extending-the-agent-sdk/) documents each extension point and how to package a standalone extension. `a2ui-agent-experimental` is one worked example: its `a2ui.experimental.decision.format` subpackage implements `InferenceFormat` with `DecisionFormat`, `Parser` with `DecisionParser`, and `PromptGenerator` with `DecisionPromptGenerator`, and its other strategies validate their output with `RendererState` and `validate_payload`.

## List your extension

Open a pull request against [`a2ui-project/a2ui`](https://github.com/a2ui-project/a2ui) that adds one row for your extension under its SDK's tab above. An extension qualifies when it meets all of the following:

- It depends only on the public entry points of the Core SDK and the Agent SDK.
- Its README states which A2UI protocol versions and which Agent SDK versions it supports.
- It has an open-source license and a named maintainer.
- It emits only standard A2UI messages, validated through `RendererState.commit` or `validate_payload` (`validatePayload` in TypeScript and Dart).

Extensions listed here that the A2UI team does not maintain are the responsibility of their authors. For community renderers, catalogs and tools, see [Community Projects](https://a2ui.org/ecosystem/renderers/).
