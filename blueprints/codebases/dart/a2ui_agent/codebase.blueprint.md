---
codebase_path: dart/a2ui_agent
associated_module: a2ui_agent
module_blueprint_commit: 24d1bf9c830071f74c9c908433e73cc6cbe0aa33
implemented_features:
  agent_functions: 87b945802660c507bc84f7f47a25199b4939efbe
  agent_renderer_app: 5f2245c530f72fbdd25002b0fe3f252595b1c4c3
  skill_generator: e4e8ee409b5dc32f97e3f452bafc07897fa6a05b
local_development:
  test_command: 'dart test'
  lint_command: 'dart analyze --fatal-infos'
  format_command: 'dart format .'
---

# **Dart Agent SDK Codebase Blueprint**

## **Architecture & Ecosystem Map**

The official Dart implementation of the A2UI Agent SDK (`a2ui_agent`), targeting A2UI protocols v0.9 and v1.0 across Direct JSON and Express inference formats.

- **Inference Formats & Prompt Generation**: Implements `InferenceFormat` and `PromptGenerator` (`lib/src/inference_format.dart`, `lib/src/prompt/generator.dart`) with concrete strategies for Direct JSON (`lib/src/inference_formats/direct_json/`) and Express (`lib/src/inference_formats/express/`). A format implements `catalogs` and three sections (`generateBaseRules`, `generateCatalogInstructions`, `generateExamples`); the `@nonVirtual` `generate()` joins them with `assembleInstructions`, as the `skill_generator` feature requires of the base contract.
- **Skill Generation**: `lib/src/skill/` holds `Skill`, `SkillSet`, and `SkillGenerator`. `SkillGenerator` wraps an `InferenceFormat` (`generateSkill`, `generateCoreSkill`, `generateCatalogSkill`, `generateSkillSet`) to build monolithic or modular `SKILL.md` documents with YAML frontmatter (`toMarkdown`) and export them to disk (`exportToDirectory`).
- **Parser & Streaming Layer**: `Parser`, `ResponsePart`, and `ResponseStream` (`lib/src/parser/`) tokenize sentinel-wrapped model responses and support incremental Direct JSON and Express streaming.
- **Express Compiler & Decompiler**: `ExpressCompiler` and `ExpressDecompiler` (`lib/src/inference_formats/express/`) compile A2UI Express DSL scopes into protocol messages and decompile messages back into Express syntax using an ANTLR-generated parser (`generated/`).
- **Processor Facades & Catalog Negotiation**: `A2uiGenerator`, `A2uiRequestProcessor`, `CatalogConfig`, `CatalogProvider`, `readRendererCapabilities` (with `a2uiClientCapabilitiesKey` and `a2uiRendererCapabilitiesKey` in `lib/src/utils/renderer_capabilities.dart`), `resolveCatalogs`, and `RendererState` (`lib/src/processor/`, `lib/src/utils/`) manage capability extraction and negotiation, pruning transformers (`lib/src/catalog_transformers/`), and multi-catalog surface validation against `a2ui_core`.
- **Bidirectional Function RPC**: `RendererToAgentMessageProcessor` and `RendererFunctionCalls` (`lib/src/rpc/`) dispatch `callAgentFunction` requests against registered catalog `AgentFunction` implementations and manage pending `callRendererFunction` invocations.
- **Agent & Renderer in One App**: `RendererState.of` (`lib/src/utils/renderer_state.dart`) wraps a renderer `MessageProcessor`, copies the `catalogs` it holds at that moment into `state.catalogs` (the initial ones, then those added via `addCatalog`; later additions do not update `state.catalogs` or `createSurface` catalog checks, though the wrapped processor still exposes them to `callRendererFunction` and new surfaces' `availableCatalogs`), passes its in-progress `ValidationConfig` as each call's `validationConfig`, and holds `callRendererFunction` messages until the outermost `apply` or `transaction` succeeds; `StreamedAnswer` (`lib/src/processor/streamed_answer.dart`) builds on it to stream ordered text, surface, and error parts.

## **Local Technical Decisions & Overrides**

- **Protocol Version Selection from Active Catalogs**: Emitted message envelopes take their protocol version from the active `Catalog` instances negotiated for the request rather than a hardcoded default.
- **Skill API in Dart terms**: `Skill` is immutable, including `metadata`. `SkillSet` takes an `Iterable<Skill>` rather than a filename-keyed map, so a key always equals its skill's `filename`; it exposes the skills as an unmodifiable `skills` map and serializes with `toMap()`. `generateCatalogInstructions` and `generateExamples` take no `include_schema` or `validate` flag, since nothing in the package uses them. The frontmatter writer double-quotes every string value and every key below the top level, as the TypeScript SDK does, and does not wrap lines, where the Python SDK's PyYAML quotes only the values that need it and wraps after column 80; `agent/skill.yaml` compares the parsed header, so both pass.
- **Skill export without `dart:io`**: `SkillSet.exportToDirectory` writes through a conditional import (`skill_files_io.dart`), so the package still compiles for the web, where the export throws `UnsupportedError`.
- **ANTLR-Generated Express Grammar**: The Express lexer and parser under `lib/src/inference_formats/express/generated/` are generated from the canonical `specification/inference_formats/express/Express.g4` grammar.
- **Prompt Generators Exported from the Package**: `lib/a2ui_agent.dart` exports `DirectJsonPromptGenerator` and `ExpressPromptGenerator` directly rather than keeping them internal to their format directories.
- **No Built-in Transport Adapters**: `dart/a2ui_agent` stays transport-agnostic and does not bundle A2A or ADK framework wrappers; callers pass decoded `RendererToAgentMessage` payloads to `RendererToAgentMessageProcessor` and read transport metadata through `readRendererCapabilities`.
- **Component Envelope Keys**: On v1.0 components, `ExpressCompiler` (`lib/src/inference_formats/express/compiler.dart`) emits `@catalogId`, `@metadata`, and `@checks`; `CatalogSchemaHelper` (`lib/src/inference_formats/express/schema_helper.dart`) strips `@catalogId`, `@metadata`, `@accessibility`, and `@checks` (plus standard bare mixins) from Express signatures while keeping custom bare properties; `ExpressDecompiler` (`lib/src/inference_formats/express/decompiler.dart`) dual-reads `@`-prefixed and undeclared legacy bare `catalogId`, `metadata`, and `checks`; and `MessageReader` (`lib/src/utils/message_reader.dart`) and `RendererState` (`lib/src/utils/renderer_state.dart`) accept `@catalogId` alongside legacy bare `catalogId` during validation and surface tracking.
- **`AnswerErrorPart<T>` Wrapper in Sealed `AnswerPart<T>`**: Because `ErrorPart` in `lib/src/parser/response_part.dart` is a `final class` in a separate library, `lib/src/processor/streamed_answer.dart` declares `AnswerErrorPart<T>` (wrapping `A2uiError`) inside the `sealed class AnswerPart<T>` hierarchy instead of unioning `ErrorPart` directly as in `agent_renderer_app.blueprint.md`.

## **Validation & Execution Recipes**

- **Test execution**: Run `dart test` to execute unit and conformance test suites.
- **Linting check**: Run `dart analyze --fatal-infos` to verify zero analyzer issues.
- **Formatting**: Format source files with `dart format .`.
