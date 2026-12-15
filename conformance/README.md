# Conformance Testing

To ensure behavioral parity across all SDK implementations (Python, Kotlin, etc.), the project maintains a language-agnostic conformance suite in this directory.

## Suite Structure

Test suites are organized by functional domain:

### Core (`core/`)

- `core/catalog.yaml`: Covers the catalog API, grouped by entry point. (1) `from_json` cases load a catalog with `Catalog.fromJson`, from an inline `catalog` or a repository-relative `catalogPath`, and check `expect` (`FromJsonExpect` in `conformance_schema.json`). `components` and `functions` list exactly the entries the loaded catalog defines, so a case can check that entries the `anyComponent` and `anyFunction` unions leave out are not loaded. The basic cases set `matchesBuiltinCatalog: true`: the published basic catalog loaded from JSON must be equivalent to the SDK's own basic catalog implementation (same id, version, component and function names, per-component property and required names, and per-function return type, callers and activation). Custom cases cover parsing rules and identifiers. `selfContained: true` requires every `$ref` in the resolved catalog schema to be a local reference that resolves within that document, and `validComponents` / `invalidComponents` list instances that must pass or fail validation. Every published catalog under `specification/<version>/catalogs/` and `catalogs/<name>/<version>/` has a `selfContained` case, and the Python suite fails if one is missing. (2) `to_json` cases compare the whole unbundled document `toJson()` returns with `expectFile`. Each case sets `builtinCatalog: basic` to serialize the SDK's own basic catalog for the case's protocol version and expects the published catalog file. (3) `round_trip` cases load `catalog` or `catalogPath` with `fromJson` (never the SDK's own implementation) and require `toJson()` to equal the input and `fromJson(out).toJson()` to equal `out`. (4) `validation_schema` cases load a published basic catalog, or a small inline catalog that exercises flattening, with `fromJson` and compare `validationSchema`, the successor of `catalogSchema`, with a golden artifact named by `expectFile` under `test_data/validation_schema/`. The goldens use the flattened shape: `allOf` envelopes are flattened, each component gets the `id` envelope, and the common types it references are inlined into `$defs`. An SDK whose output has a different shape lists the case as a known divergence. (5) `derive` cases (`DeriveTest`) load `catalog` or `catalogPath` with `fromJson`, derive a catalog from it with `args`, and check `expect` (`DeriveExpect`): the derived catalog's ID, protocol version, entries, theme and instructions, and the top-level keys its `toJson()` document leaves out. In `args.components` and `args.functions`, a name keeps the source's entry and a map with one key is a new entry. A harness fails a case whose `expect` block uses a key its definition does not list. All comparisons ignore object key order and the order of `enum` and `required` values.
- `core/common_types.yaml`: Compares the common types schema that an SDK generates from its own models (`action: common_types_schema`) with the published `specification/<version>/json/common_types.json`. Both documents are compared as canonical JSON with sorted keys and must be identical. It also checks the rules those types enforce (`action: validate_common_type`): each step's `value` is validated as the named `definition` with the SDK's own model. A step with `expectError` must be rejected, and any other step must be accepted and serialize back to the same JSON.
- `core/agent_to_renderer.yaml`: Compares the `agent_to_renderer` (`server_to_client`) message schema that an SDK generates from its own models (`action: agent_to_renderer_schema`) with the published `specification/<version>/json/server_to_client.json` or `specification/<version>/json/agent_to_renderer.json`. Both documents are compared as canonical JSON with sorted keys and must be identical.
- `core/accessibility.yaml`: Covers 6 v1.0 accessibility attribute and data binding cases (`action: accessibility_check`). Each case checks static and data-bound `label`, `description`, `live`, and `hidden` attributes across Core SDKs and UI renderers.
- `core/adapter_conformance.yaml`: Covers 13 v1.0 UI framework adapter cases (`action: render_surface`). Each case steps through message processing, data updates, user interactions, and surface disposal. It checks rendered view hierarchies, accessibility attributes, validation states, and outbound actions across `@a2ui/lit`, `@a2ui/react`, `@a2ui/angular`, `a2ui_flutter`, and `A2UISwiftUI`.
- `core/error_responses.yaml`: Covers 23 renderer-to-agent `error` cases and 1 non-strict buffered streaming case across v0.9 and v1.0 (`action: validate`). Error cases check the error category, `expectError.rendererError` payload (`code`, `message`, and applicable `surfaceId`, `functionCallId`, or JSON Pointer `path`), and outbound schemas `client_to_server.json` (v0.9) and `renderer_to_agent.json` (v1.0).
- `core/rpc_functions.yaml`: Covers 23 `callRendererFunction` and `rendererFunctionResponse` lifecycle, timeout, cancellation, and error cases (`action: handle_rpc`).
- `core/validator_v0_8.yaml`, `core/validator_v0_9.yaml`, `core/validator_v1_0.yaml`: Contain test cases for schema and structural validation, one suite per protocol version. They cover envelope and component schema checks, duplicate IDs, missing roots, dangling references, cycles, reachability (including list templates and custom v0.8 roots), nesting depth limits, invalid paths, multiple surfaces, and incremental updates. Every case uses `action: validate` in strict mode. The messages in a step are processed in order, so a later message is checked against the components that earlier messages in the same step created. These three suites replace the former `core/validator.yaml`.
- `core/data_model.yaml`: Contains test cases for the reactive data model, verifying JSON Pointer reads and writes, container creation, deletion, and observer notification.
- `core/message_processor_v0_8.yaml`, `core/message_processor_v0_9.yaml`, `core/message_processor_v1_0.yaml`: Contain test cases for the message processor's state machine, one suite per protocol version. A step of a `process_messages` case may set `validationConfig`, the validation rules for that call only (`ExecutionContext.validationConfig`), in place of the rules the processor was created with. A rule the step leaves out is strict. Every core SDK supports these steps (`blueprints/modules/a2ui_core.blueprint.md`).
- `core/add_catalog.yaml`: Contains test cases for `MessageProcessor.addCatalog`, which adds a catalog to a processor after it is built. A `process_messages` step may list `addCatalogPaths`: the harness loads each catalog with `fromJson` and adds it with `addCatalog` before it processes the step's messages. The cases cover a `createSurface` that names the added catalog, an existing active surface receiving a version-compatible added catalog, and an id the processor already holds.
- `core/node_resolution.yaml`: Covers 16 reactive `NodeResolver` and `ComponentNode` cases (`action: resolve_nodes`) executed across TypeScript (`@a2ui/web_core`), Python (`a2ui_core`), Dart (`a2ui_core`), and Swift (`A2UICore`). Scenarios check node tree materialization, scoped template bindings, incremental message streams (`op: process_messages`), cycle and orphan recovery, rule evaluation, action dispatch, and disposal. See [the case format](core/node_resolution.md).
- `core/url_security_policy.yaml`: Covers the URL security policy described in [`specification/proposals/url_security_policy.md`](../specification/proposals/url_security_policy.md). (1) `url_policy_check` cases build a policy from `policy` and check each step's `url` in its `context` (`media`, `navigation`, or `embed`). `expect` is the URL the policy returns, or `null` when it blocks the URL. `policy.type` is `permissive` or `allowlist` (both accept optional `allowedMediaDataTypes`); `allowlist` adds optional per-context host lists (`media`, `navigation`, `embed`; omitted contexts fail closed as `[]`), `allowHttp` (contexts that allow plaintext `http:` in addition to `https:`), `allowRelative` (contexts that keep relative URLs) and `rewrite`. A `rewrite.<context>.prefix` stands for a rewrite hook that turns an allowed absolute `http(s)` URL into the prefix followed by the URL percent-encoded as JavaScript's `encodeURIComponent` does, and leaves other URLs unchanged. (2) `url_policy_resolution` cases load `catalogPaths` and inline `catalogs`, process the v1.0 `messages` under `policy`, and check `expect.components`: component ID on surface `'main'` to resolved props, where only named props are checked and an expected `null`, at any depth, matches an absent or null value. Each optional step either processes more `messages` or dispatches a component's `action` prop with `dispatchAction` (`surfaceId`, `componentId`, `userActivation`, which defaults to `true`), and then checks `expect`. After a `dispatchAction`, `openedUrls` lists exactly the URLs that reached the host's open-URL handler and `errors` lists exactly the surface errors (`code`, optional `surfaceId` and `message` regular expression); both default to `[]`. Optional `warnings` lists local-only surface warnings expected during resolution or a step. The published basic catalogs carry `x-a2ui-url-context: "media"` directly on `Image.url`, `Video.url`, `Video.posterUrl`, `AudioPlayer.url`, and (in v0.9/v0.9.1) `theme.iconUrl`. (3) `url_policy_entries` cases create an allowlist policy whose media host list is the step's `entry` and check that creation succeeds when `valid` is true and fails with the SDK's invalid-entry error when it is false. (4) `url_redact` cases check the redacted form that `URL_BLOCKED` warnings carry for each step's `url`. No core harness runs this suite yet; each records its cases as skipped with a reason naming #4045.
- `core/expressions.yaml`: Contains test cases for the client-side expression parser behind `formatString`, covering literals, data bindings, function calls, nested interpolation, escaped markers and parse errors.
- `core/functions.yaml`: Contains test cases for the basic catalog functions, for the catalog a function call runs in on a surface, and for a call on a surface to a function whose `allowedCallers` is `agentOnly`, which the renderer refuses. See [Writing cases for `evaluate_function`](#writing-cases-for-evaluate_function).
- `core/message_processor_scaling.yaml`: Timing cases for `processMessages`, with a validation config and without one, which check that a surface arriving in many small messages takes time in proportion to its size. See [Timing cases](#timing-cases).
- `core/agent_function_routing.yaml`: Covers the v1.0 fallback routing of function calls to the agent with `callAgentFunction` ("Function Location Resolution & Fallback Routing" in the v1.0 protocol): which calls are sent and which run or fail locally, the `catalogId` an outbound call names, the value while a call is pending and once the agent answers, how an agent error is reported, surface-level caching and request sharing for reactive bindings (including canonical argument key ordering), fresh execution without sharing or caching for imperative action calls, event actions whose `context` and `userMessage` call the agent (resolved in order, stopping at the first failure), arguments with no JSON form, `agentOnly` functions, pending check rules, cancellation when the surface is deleted or its calls are cancelled, when a failed or cancelled call is sent again, template parts that never route, sibling arguments sent together, refused calls in actions, and malformed event context values. See [Writing cases for `route_agent_function`](#writing-cases-for-route_agent_function).

### Agent (`agent/`)

These suites describe the agent SDK interface specified in [`blueprints/modules/a2ui_agent.blueprint.md`](../blueprints/modules/a2ui_agent.blueprint.md). See [Implementing conformance harnesses](conformance_harness_implementation_guide.md) for instructions on building a test harness for these suites on a new platform.

The suites that do not depend on an inference format sit directly under `agent/`:

- `agent/catalog_transformer.yaml`: Applying component and function pruning rules to a catalog before it reaches a prompt or a validator.
- `agent/catalog_provider.yaml`: Loading catalog documents from the filesystem, including the identity and protocol version checks a provider performs.
- `agent/catalog_resolution.yaml`: Negotiating renderer capabilities against the catalogs an agent registered, including inline catalogs.
- `agent/renderer_capabilities.yaml`: Reading and validating renderer capabilities from transport metadata (`a2uiRendererCapabilities` in v1.0 and `a2uiClientCapabilities` in v0.8, v0.9, and v0.9.1) before passing them to catalog resolution.
- `agent/request_processor.yaml`: Building an inference format from its factory, and taking registered catalogs and renderer capabilities through to a request processor.
- `agent/skill.yaml`: Generating skill documents and skill sets from a format and its catalogs the way an agent calls `SkillGenerator`: with the default names, descriptions and catalogs and with given ones, for one catalog and for two, with examples and without. It also checks looking skills up in a skill set, exporting a skill set to a directory, and that a monolithic skill's body equals the prompt snippet for the same catalogs (`monolithic_skill_equals_prompt_snippet`).
- `agent/multi_catalog_formats.yaml`: Resolving components and function calls across active catalogs (omitting `createSurface.catalogId` when multiple catalogs are active, resolving un-annotated components and function calls by name when unique across active catalogs, and requiring an explicit `catalogId` override when ambiguous), across `direct_json` (and later `express`): compiling, decompiling (including omitting `catalogId` when name lookup is unambiguous), parsing a response, rendering a prompt snippet, and building a format. Component order inside a message carries no meaning, so a harness may compare the `components` of a compiled message by `id`.
- `agent/agent_functions.yaml`: Agent functions (v1.0) and the agent's side of the messages a renderer sends. It covers declaring agent functions on the agent's copy of a catalog (including building one from the catalog's own declaration), answering `callAgentFunction` (the response values and error codes, schema defaults, the handler's context, and which catalog a call runs in), validating model output that calls agent functions, and how `RendererToAgentMessageProcessor` routes `action`, `error` and `rendererFunctionResponse` messages to its callbacks. See [Writing cases for the agent function suite](#writing-cases-for-the-agent-function-suite).
- `agent/renderer_function_calls.yaml`: The agent calling renderer functions with `callRendererFunction` (v1.0): the message it builds, settling calls with responses, ignoring unknown, late and duplicate responses, timeouts, disposal and the limit on pending calls. See [Writing cases for the agent function suite](#writing-cases-for-the-agent-function-suite).
- `agent/streamed_answer.yaml`: Reading a streamed answer into a renderer's message processor, for an app that is both the agent and the renderer, and keeping the answer's text, surfaces and rejected blocks in the order the model wrote them. It runs on `direct_json`, the format that streams. The suite belongs to the optional `agent_renderer_app` feature, and only an SDK that implements it runs the suite.

A case names its format with `args.format`, an `InferenceFormatName`: `direct_json` (or `express`).

#### Per-format suites (`agent/direct_json/`, `agent/express/`)

Everything a format decides for itself is covered once per format, in a folder named for it:

- `prompt_generator.yaml`: Rendering the system prompt snippet for a set of active catalogs. Both folders.
- `response_parser.yaml`: Unwrapping a response into raw blocks, testing whether a response carries format content (`has_format_content`), wrapping parts back into a response, and parsing a whole response end to end. Both folders.
- `compiler.yaml`: Compiling one raw block into A2UI messages. Both folders.
- `decompiler.yaml`: Writing messages back into the format's own notation, which is how a prompt example is authored as messages and shown to a model as notation. Both folders.
- `response_streaming.yaml`: Parsing a response one chunk at a time, including the point at which a payload can first be emitted, the parts an error carries in its partial results, reading past a rejected block, and whether the response ends inside a block. Both folders: `direct_json/` emits each message progressively as it reads, and `express/` emits each statement as its type completes.
- `scaling.yaml`: Timing cases, which check that the time to parse a payload grows in proportion to the payload: streaming and compiling in `direct_json/`, compiling in `express/`. See [Timing cases](#timing-cases).

The blueprint declares `wrap`, `unwrap`, `compile`, `decompile` and `parse_response` on a single `Parser` interface, so `response_parser.yaml`, `compiler.yaml` and `decompiler.yaml` are three files for one interface. They are split by call because each has rules of its own: where a payload begins and ends, what it means, and how it is written back. The Express compiler suite is by far the largest of the three, since Express has a grammar to get right and direct JSON does not.

Each folder is self-contained. A rule that holds for both formats has a case in each, written against that format's own output, rather than one shared case that a harness would have to gate. That costs some duplication and buys two things: an implementer adding a format can run one folder and know when they are done, and a rule that turns out to differ by format has somewhere to differ. The differences are real — direct JSON streams JSON messages progressively while Express streams DSL statements incrementally — and the suite headers say which asymmetries are deliberate.

#### Legacy agent suites (`agent/legacy/`)

`agent/legacy/` holds the suites for the earlier pre-blueprint agent interface. `python/a2ui_agent` and `dart/a2ui_agent` implement the current blueprint interface and run none of them, the TypeScript agent harness still runs the subset of `legacy/parser.yaml` and `legacy/inference_format.yaml` that the current suites do not supersede ([`loader.ts`](../typescript/agents/a2ui_agent/tests/conformance/loader.ts)), and no current harness executes `legacy/streaming_parser.yaml`. New cases belong in the suites above.

- `agent/legacy/streaming_parser.yaml`: Streaming parser cases, verifying chunk buffering, incremental yielding, and edge cases like cut tokens.
- `agent/legacy/parser.yaml`: Non-streaming parsing and payload fixing.
- `agent/legacy/inference_format.yaml`: Inference formats and schema managers (select_catalog, load_catalog, generate_prompt).

#### Builder suite (`agent/builder/`)

`agent/builder/builder.yaml` covers the typesafe builder API described in [`blueprints/features/typesafe_builder_api.blueprint.md`](../blueprints/features/typesafe_builder_api.blueprint.md): the authoring surface an agent uses to construct a UI in its own language rather than by emitting JSON.

It is the one suite under `agent/` that does not use the case vocabulary below. A case declares a builder AST and names a golden document under `agent/builder/golden/`, and a harness asserts twice: that builder output equals the golden, and that the golden passes the A2UI validator. The second assertion is what catches a golden that froze a bug. `agent/builder/README.md` describes the AST notation and how to regenerate the goldens.

### Extensions (`extensions/`)

- `extensions/a2a/a2a_integration.yaml`: Contains test cases for A2A protocol event and part conversions.
- `extensions/adk/adk_extensions.yaml`: Contains test cases for ADK extensions and RPC handling.

### End-to-end (`e2e/`)

End-to-end conformance scenarios in `e2e/` capture complete multi-turn conversational transcripts and user interactions. Each scenario validates:

- **Agent half**: Inbound chunks for each declared format (`direct_json`, `express`) are streamed and single-shot parsed by the agent SDK's response parser, verifying that they yield the exact expected wire messages (`expectWire`) with adjacent text parts merged.
- **Renderer half**: The `a2ui` messages from each turn are dispatched into framework adapter harnesses (or `MessageProcessor`), which verify the resulting resolved view trees (`expectViewTree`), execute simulated user interactions (`uiOps`), and assert outbound event envelopes (`expectOutbound`) and data model states (`expectDataModel`).

Harnesses running the agent half:

- Python Agent: `python/a2ui_agent`
- TypeScript Agent: `typescript/agents/a2ui_agent`
- Dart Agent: `dart/a2ui_agent`

Harnesses running the renderer half:

- Web Renderers: `@a2ui/lit`, `@a2ui/react`, `@a2ui/angular`
- Flutter Renderer: `dart/a2ui_flutter`
- SwiftUI Renderer: `swift/swiftui`

#### Adding an e2e scenario

1. Author a new scenario YAML file in `conformance/e2e/<scenario_name>.yaml`.
2. Specify `action: e2e_scenario`, `protocolVersion` (e.g. `"1.0"`), `catalogPaths`, `formats` (e.g. `[direct_json, express]`), and multi-turn exchanges with `modelChunks`, `expectWire`, `expectViewTree`, and optional `uiOps`, `expectDataModel`, and `expectOutbound`.
3. Verify the scenario using `pytest conformance/tests/test_e2e_scenarios.py`.
4. Regenerate the v0.9.1 copies under `conformance/e2e/v0_9_1/` with `uv run --package a2ui-agent-sdk python conformance/scripts/lower_e2e_scenarios.py`.

All static test data and simplified schemas are located in the `test_data/` directory.

`conformance_schema.json` at the root is the JSON schema that validates the structure of YAML test files across all domains.

## Usage in SDKs

Each language SDK implements test harnesses that:

1. Read the YAML files.
2. Feed the inputs to the language's specific implementation of the parser/validator/compiler.
3. Assert that the output matches the expected results defined in the YAML.

Refer to the test harnesses across Core SDKs and UI framework renderers for worked examples of running conformance suites:

- Python Core: `python/a2ui_core/tests/conformance/`, one `test_*_conformance.py` module per suite family; `suite_registry.py` maps each conformance action to its module (with per-suite overrides in `SUITE_ACTION_OVERRIDES`), and `harness.py` holds the shared runner
- Python Agent: `python/a2ui_agent/tests/conformance/`, for example `test_express_conformance.py` and `test_direct_json_conformance.py`, with shared helpers in `format_harness.py`
- TypeScript Web Core: `typescript/core/web_core/tests/conformance/conformance_test.mjs`, `typescript/core/web_core/tests/conformance/node-resolution.ts`, and `typescript/core/web_core/tests/conformance/accessibility_conformance.test.ts`
- Web Renderers (`@a2ui/lit`, `@a2ui/react`, `@a2ui/angular`): `typescript/renderers/lit/src/tests/adapter_conformance.test.ts`, `typescript/renderers/react/tests/adapter_conformance.test.tsx`, and `typescript/renderers/angular/src/adapter_conformance.spec.ts`
- Dart Core and Flutter Renderer: `dart/a2ui_core/test/conformance/validator_conformance_test.dart`, `dart/a2ui_core/test/conformance/node_resolution_conformance_test.dart`, and `dart/a2ui_flutter/test/adapter_conformance_test.dart`
- Swift Core and SwiftUI Renderer: `swift/core/Tests/A2UIConformanceTests/ValidatorConformanceTests.swift`, `swift/core/Tests/A2UIConformanceTests/NodeResolutionConformanceTests.swift`, and `swift/swiftui/Tests/A2UISwiftUITests/AdapterConformanceTests.swift`

Both Dart and TypeScript locate the suite by walking up from the test file, so they need no configured path. When implementing conformance harnesses for a new language or platform, across the Core SDK, Inference SDK, and framework adapter tiers, see [Implementing conformance harnesses](conformance_harness_implementation_guide.md).

## Harness Configuration & Transition Skip Lists

Every conformance test runner must declare two top-level configuration variables:

1. **`SUPPORTED_PROTOCOL_VERSIONS`**: A set/list of A2UI protocol versions supported by the SDK or harness (e.g. `{'0.8', '0.9', '1.0'}`). Test cases specifying a version outside this set are skipped cleanly.
2. **`SKIP_TEST_NAMES`**: A transition skip list containing test case names to temporarily skip during active feature transitions. At the start of a feature migration, test names for unimplemented features are added to this set and progressively removed as feature implementations complete. Skipped tests are logged as `[SKIPPED]` without marking test runs as failures.

When `A2UI_CONFORMANCE_MANIFEST_DIR` is set in CI, each harness writes one JSON Lines record per executed or skipped case to that directory, validated against [`executed_case_manifest.schema.json`](executed_case_manifest.schema.json), and [`scripts/check_executed_cases.py`](scripts/check_executed_cases.py) compares the recorded cases against the suite globs in [`manifest_corpora.json`](manifest_corpora.json). See [Executed-case manifest](conformance_harness_implementation_guide.md#5-executed-case-manifest) in the harness implementation guide for the record format, strict dispatch rules, and comparer flags. A harness that records a case as `skipped` or `xfailed` still passes that check, so for the Dart harnesses CI also passes [`allowed_skips.yaml`](allowed_skips.yaml), which lists the only skips they may record by design, each keyed on suite globs and, optionally, case-name globs and the `protocolVersion` the suite YAML states; any other skip or expected failure fails the build.

`features.yaml` (validated by [`features.schema.json`](features.schema.json)) maps each protocol, blueprint, and SDK audit feature ID (`F-CORE-*`, `F-AGT-*`, `F-RND-*`, `F-BP-*`) to its specification and blueprint anchors and the harnesses claiming support. Test cases list the feature IDs they exercise under `features`, and [`scripts/check_feature_coverage.py`](scripts/check_feature_coverage.py) checks both static registry integrity (`--static`) and per-harness execution against the manifest directory (`--manifest-dir` and `--harness`).

Client-side implementations run these suites too:

> **Note**: Conformance tests provide the primary verification of protocol and inference format specifications across languages. Unit tests in SDK packages are reserved for language-specific implementation residue (e.g., exception types, thread-safety, stream lifecycle). To test everything, both unit tests and conformance tests must be run.

### Specification Example Round-Trip Verification

In addition to the declarative YAML conformance suites, SDKs implementing inference formats (such as Express) should implement an example round-trip test that iterates across all golden JSON examples in `catalogs/basic/v1/examples/*.json`, decompiles them into the target format notation, recompiles them back to messages, and asserts semantic equivalence against the original payload. Refer to `python/a2ui_agent/tests/test_specification_roundtrip.py` for a worked example of this test.

### Writing cases for `parse_expression_template`

`input` is the template string handed to the parser, and `expect` is the sequence of parsed parts — literal strings, data bindings (`{path: ...}`) and function calls (`{call: ..., args: ..., returnType: ...}`).

Harnesses join adjacent literal parts before comparing, and drop empty ones. A case therefore fixes what a template _means_, not how a given implementation splits the literal text around its values; implementations that split literal runs differently still conform as long as the values and the text agree.

Errors are expressed with the suite's language-agnostic categories rather than an SDK's class names: `ParseError` maps to `A2uiExpressionError` in both the Dart and TypeScript clients, and `message` is matched as a regular expression against the error's text.

### Timing cases

The `scaling.yaml` suites and `core/message_processor_scaling.yaml` time an operation rather than check what it returns, so that a parser or processor that returns the right result with a cost growing with the square of the payload fails a test. A `measure_growth` case (`MeasureGrowthTest` in `conformance_schema.json`) times `operation` on a payload written at the two `sizes`, n and 4n, and expects the larger to take at most `max_ratio` times as long as the smaller: a linear cost takes about 4 times as long and a quadratic one about 16 times, and the limit of 8 tells them apart. A `measure_overhead` case (`MeasureOverheadTest`) times streaming a payload against compiling it, and expects streaming to take at most `max_ratio` times as long. A payload is a `PayloadTemplate`: text segments and segments repeated n times, so every SDK times the same bytes. [`agent/direct_json/scaling.yaml`](agent/direct_json/scaling.yaml) describes how a harness times a case.

Times depend on the machine and its load, so a harness runs these cases apart from its other tests and one at a time. The Dart packages tag them `performance`, which their `dart_test.yaml` skips unless `dart test -P performance` asks for them, and CI runs them in a job of their own. The Python packages mark them `performance`, which the root `pyproject.toml` deselects unless `uv run pytest -m performance` asks for them, and the Python CI workflow runs them in a job of their own; the Python core runs `core/message_processor_scaling.yaml` this way, and the Python agent SDK runs `agent/direct_json/scaling.yaml` and `agent/express/scaling.yaml`. The TypeScript web core runs `core/message_processor_scaling.yaml`, and the TypeScript agent SDK runs `agent/direct_json/scaling.yaml` and `agent/express/scaling.yaml`, with `yarn test:timing`, which their `test` targets leave out, through the timing runner in [`typescript/core/web_core/tests/timing/timing.mjs`](../typescript/core/web_core/tests/timing/timing.mjs), and CI runs them in jobs of their own. The Swift core runs `core/message_processor_scaling.yaml` only when `A2UI_RUN_TIMING=1` is set, as in `A2UI_RUN_TIMING=1 swift test -c release -Xswiftc -enable-testing --filter MessageProcessorScalingConformanceTests`, and its CI workflow runs them in a job of their own. A harness that has no such runner skips the two actions with a reason.

### Writing cases for `evaluate_function`

An `evaluate_function` case (`EvaluateFunctionTest` in `conformance_schema.json`) names a `function` and its `args`, and states the result in `expect` or the failure in `expectError`. Without a `surface` block, the harness invokes the function's implementation directly in the case's default catalog, which is how `core/functions.yaml` checks what each basic catalog function computes.

A `surface` block makes the harness evaluate the function as a call on a surface instead, so the call goes through catalog resolution. The harness builds a surface for the case's `protocolVersion`. The catalogs from `catalogPaths` that are built for that version are the surface's available catalogs; a catalog built for another version is loaded but not available on the surface. `surface.catalogId` names the surface default catalog, which must be one of the available catalogs. A v1.0 case omits it to describe a surface without a default catalog. The case-level `catalogId` is the `catalogId` the call itself names. The harness then evaluates `{"@call": function, "catalogId": catalogId, "args": args}` (or `call` instead of `@call` before v1.0) through the surface's data context at the root path. `args` may hold nested calls, which are resolved the same way.

From v1.0, a call runs in the catalog its own `catalogId` names, else in the surface default, else it fails with a `CatalogError`. Before v1.0, a call's `catalogId` is ignored and the call runs in the surface catalog. Some SDKs report an evaluation failure on the surface's error channel and return no value instead of raising. A harness treats the first error reported that way as raised, and fails a case that expects an error when the SDK neither raises nor reports one. `@index` has no `evaluate_function` case, because it is only defined inside a list template, which this action cannot describe.

### Writing cases for `route_agent_function`

A `route_agent_function` case (`RouteAgentFunctionTest` in `conformance_schema.json`) builds the `catalogs` it lists for its `protocolVersion`, gives them to a message processor, creates surface `main` with a `createSurface` message, and sets `dataModel` at `"/"` when present. `surface.catalogId` names the surface default catalog; a case omits it to describe a surface without one. The processor has an outbound listener that records the messages it sends, unless `surface.outboundListener` is `false`, in which case it has no way to reach the agent. A catalog's `localFunctions` are taken from the SDK's own basic catalog for the case's version, so they run on the renderer. Its `agentFunctions` are declared with the JSON Schema of their `args` (and optionally `returnType`, `requiresUserActivation` and `allowedCallers`) but no implementation, so they are schema-only. Every other function name is undeclared.

The case then runs its `steps` in order. An `evaluate` step evaluates a `FunctionCall` on the surface's root data context, in the way `as` names: as a component `binding` (the default), as the `condition` of a check rule (`check`), or as the `functionCall` of an `action`, which runs at once with user activation. With `as: event`, `evaluate` holds the `event` object of an action instead, which runs at once with user activation, as a component's action does, and is dispatched once its `context` and `userMessage` have resolved. A `respond` step processes an `agentFunctionResponse` answering the `call`-th `callAgentFunction` the case has sent, with its `value` or `error`. An `updateData` step sets `value` at `path` in the surface data model. A `cancelSurfaceCalls` step cancels the surface's pending agent calls with RPC code `CANCELLED`, as the RPC handler does when a surface is deleted, but leaves the surface live. A `deleteSurface` step processes a `deleteSurface` message for surface `main`; later steps cannot read values from it. After each step the harness lets pending asynchronous work run, then checks:

- `expectOutbound`: the `callFunction` payloads of the `callAgentFunction` messages the step sent, in order. Each message must name surface `main`; its `functionCallId` is not compared. A step without `expectOutbound` must send nothing. With `outboundInAnyOrder: true` the payloads are compared without regard to order, for calls sent concurrently, such as the sibling arguments of one function.
- `expectErrors`: the errors the surface reported during the step, in order, by `code` and, optionally, a substring of the `message`. A step without `expectErrors` must report none.
- `expectValues`: the current value of every `binding` and `check` evaluated so far in the case, in order. A pending binding value is `null`, as is `undefined` or `None`. A check's value is whether its rule passes; a rule that waits for the agent does not fail, so it passes. An `action` or `event` has no value.
- `expectActions`: the actions the surface dispatched during the step, in order, by `name`, `context` and, when the action has one, `userMessage`. A step without `expectActions` must dispatch none.

The cases use no timers, so they do not cover the timeout of an agent call. An SDK that cannot run a case lists it as a known divergence with the reason. Re-evaluating a binding whose cancelled call should be sent again has no single trigger that works in every core, so that rule has two cases, and each core runs the one that fits how it re-evaluates: `..._when_its_value_is_rewritten` (TypeScript and Dart) and `..._on_unrelated_change` (Python and Swift). An agent-initiated `callRendererFunction` whose argument calls an agent function is not covered here, because the suite has no step that sends one and the basic catalog has no function an agent may call; each SDK covers it in its unit tests.

### Writing cases for the agent function suite

`agent/agent_functions.yaml` declares agent functions in `AgentFunctionCatalog` entries (`conformance_schema.json`): a catalog document in `catalog`, named as in the other agent suites, and `agent_functions`, the functions the agent adds to its copy of that catalog (`copy_with(agent_functions=...)`), by name. A declaration carries the JSON Schema of the function's `args`, its `returnType`, and optionally `description` and `requiresUserActivation`; an agent function built this way is `rendererOnly`. Two optional fields change how it is built:

- `from_api: true` builds it from the catalog's own declaration of the function (`AgentFunction.from_api`), which keeps that declaration's `allowedCallers`. If the catalog declares no such function, the harness builds the declaration from `returnType`, `args` and `description`, and the catalog must refuse it.
- `name` gives the function a name other than its key, so a case can declare two agent functions with one name.

The `args` schema may declare local `$defs`. A `#/$defs/X` reference inside it resolves against the catalog's root `$defs` merged with the function's local `$defs`, and the catalog document hoists the local ones into its root `$defs`. Since the document keeps one definition per name, building the catalog fails with a `CatalogError` when a local name is also defined, differently (compared as JSON values), in the catalog's root `$defs` or in another agent function's local `$defs` on the same catalog. The error names the definition and the function. An identical definition is accepted.

In place of a handler a declaration states a `behavior`, so every SDK runs the same function:

- `returns`: returns that value, which may be `null`.
- `returns_args: true`: returns the arguments the handler received, after validation and with the schema's defaults applied.
- `returns_context: true`: returns the context of the call as `{catalogId, surfaceId, functionCallId}`.
- `raises`: fails with `message`. With `code`, it fails the way the SDK lets a handler choose the response's RPC error code. With `validation: true`, it fails with the SDK's validation error (`A2uiValidationError`), which is still a handler error, answered with `EXECUTION_ERROR`. With neither, it fails with an ordinary error, also answered with `EXECUTION_ERROR`. Only the messages of the first two reach the renderer as written; the message sent for an ordinary failure is SDK-defined and may be redacted, so a case does not check it.

The harness counts the runs of each case's handlers. When a case expects a reply whose `error.code` is `INVALID_FUNCTION_CALL` or `UNKNOWN_FUNCTION`, or expects an `expect_error`, no handler may have run.

The suite has four actions:

- `declare_agent_functions` builds one catalog with its agent functions. `expect` lists, without regard to order, the catalog's functions (agent functions included), its agent functions, and the functions its `toJson()` document lists. `expect_error` names a catalog the SDK must refuse to build: an agent function that takes the name of a function the catalog declares, two agent functions with one name, one whose parameter names aren't UAX #31 identifiers (on a v1.0 catalog), one built with `from_api` from a function the catalog doesn't declare, one whose local `$defs` define a name differently from the catalog or another agent function, or one built from an `agentOnly` declaration or from one that requires user activation without being `rendererOnly`.
- `handle_agent_function` builds a `RendererToAgentMessageProcessor` from the `catalogs` and processes `message`, a `callAgentFunction` message as received. When `callFunction.catalogId` is omitted, the processor runs the function if exactly one registered catalog declares it, answers `UNKNOWN_FUNCTION` if none does, and answers `INVALID_FUNCTION_CALL` if more than one does. The result must be handled, with exactly one reply. `expect` is the body of that `agentFunctionResponse`: `functionCallId` and either `value` or `error`. `error.code` is compared exactly and `error.message` is a substring of the message sent. `expect_error` means building the catalogs and the processor, or processing the message, fails instead of answering it; the harness builds them inside the error check. Processing fails only when the message has no `functionCallId` to copy.
- `validate_payload` validates `messages` against the `catalogs`, the way an agent checks model output before sending it. A case states `expect_valid: true` or `expect_error`, which also covers building the catalogs, so the harness builds them inside the error check.
- `process_renderer_message` builds a `RendererToAgentMessageProcessor` from the agent functions of the optional `catalog`, or of `catalogs` for a case that needs more than one, and the callbacks named in `callbacks` (`action`, `error` and `rendererFunctionResponse`, for `on_action`, `on_error` and `on_renderer_function_response`), each of which records the message it receives, then processes `message`. A `callbacks` entry is either a kind, whose callback handles the message, or `{kind, declines: true}`, whose callback declines it (returns false). `expect.handled` is the result's `handled`. `expect.replies` lists the replies, serialized, in order; they are compared exactly, except that an expected `error.message` is a substring of the one sent and may be left out, and an absent `replies` means none. `expect.callback` is the one callback that ran, whether it handled or declined the message, as `{kind, message}` with the message it received, serialized, with `action.timestamp` values compared as ISO 8601 instants (so `2026-01-01T00:00:00Z` matches `2026-01-01T00:00:00.000Z`); absent, no callback ran. `expect_error` means building the processor (for example from two catalogs with one id, a `CatalogError`) or processing the message fails, and then no callback runs either. Every parsed JSON message must be an object with `version: "1.0"` and one message-kind key (`ValidationError` otherwise), while `action`, `error` and `rendererFunctionResponse` bodies are schema-validated only when their callback is set.

In all four actions, `expect_error` is an `AgentFunctionExpectError`: a required `category`, `CatalogError` or `ValidationError`, and an optional `message`. The harness checks the error's category, and matches `message` as a literal substring of the error's text, not as a regular expression. A harness fails a case whose `expect_error` has any other key, so that an unrelated exception can't pass it.

`agent/renderer_function_calls.yaml` has one action:

- `call_renderer_function` makes calls to renderer functions and settles them, in `steps`. Each step does one thing: `call` makes a call named by its `label` (with `catalogId`, `name`, and optionally `args`, `surfaceId`, `functionCallId` and `timeout_ms`; `args` may be any JSON value, so a case can check that a non-object is refused), `respond` hands over a `rendererFunctionResponse` for a labelled `call` or a literal `functionCallId`, `advance_ms` moves the clock, and `dispose` disposes the calls with an optional `reason`. `args` may set `default_timeout_ms` (otherwise the SDK's default of 30 seconds applies), `max_pending`, and `catalogs`, the agent's catalogs that each `call` is checked against. A case may have `expect_error` (`RendererCallsBuildError`: a required `category`, which is `CatalogError`, and an optional literal-substring `message`) instead of `steps`, when building the calls helper must fail. A harness that hands responses over through a `RendererToAgentMessageProcessor`, with `resolve` as `on_renderer_function_response`, also checks that a response is handled exactly when its call is pending: `resolve` declines unknown, late and duplicate responses.

A `call_renderer_function` harness runs the calls on a fake clock that only `advance_ms` moves, so the cases never wait on real time and a timer fires exactly when the clock reaches it. After each step it lets pending asynchronous work run, then checks:

- `expect_message`, on a `call` step: the `callRendererFunction` message without its `functionCallId`. Separately, the harness checks that every call in a case got a different, non-empty `functionCallId`.
- `expect_error`, on a `call` step (`RendererCallError`): the call is refused with that RPC error `code`, and, when `message` is set, a message containing it as a literal substring. No other keys are allowed.
- `expect_calls`: the state of each labelled call, which is `pending`, `{value}`, or `{error: {code, message?}}` with `message` a substring.
- `expect_pending_count`: how many calls are waiting for a response.

Each entry of `catalogs` (`RendererCallCatalog` in `conformance_schema.json`) is a v1.0 catalog that the harness builds in code, not from a catalog document, so the catalog schema's rules don't apply to it:

```yaml
catalogs:
  - catalogId: conformance/device
    functions:
      getLocation: {allowedCallers: rendererOrAgent}
      vibrate: {allowedCallers: rendererOrAgent, requiresUserActivation: true}
      formatLocal: {} # allowedCallers omitted, so rendererOnly
```

Each function takes any object as its arguments (schema `{type: object}`) and returns `any`; `allowedCallers` and `requiresUserActivation` are left unset when the case leaves them out. With `catalogs`, `call` fails with `UNKNOWN_FUNCTION` when `catalogId` names no catalog or the catalog lacks the function, and with `INVALID_FUNCTION_CALL` when the function is `rendererOnly` (or leaves `allowedCallers` out) or requires user activation. Two catalogs with one id make building the helper fail with a `CatalogError`.

Before the catalog checks, `call` checks its own arguments, in this order: an empty given `functionCallId`, then (after the duplicate and pending-limit checks) an empty `name`, an empty `catalogId`, a `name` that isn't a UAX #31 identifier or starts with `@`, and `args` that aren't an object with identifier keys and JSON values. Each is `INVALID_FUNCTION_CALL`. Two cases pin the order with `expect_error.message`: an empty name and catalogId must give a message containing `function name`, and a bad argument key sent to a `rendererOnly` function must give a message containing the key. An SDK's message for a bad argument key names the key. A statically typed SDK whose `call` can't take a non-object `args` (Dart) meets `test_call_renderer_function_with_args_that_are_not_an_object` by showing that such a value can't be passed (a type error), with nothing sent or pending, instead of raising `INVALID_FUNCTION_CALL`.

The Python, TypeScript and Dart agent harnesses run this suite.

### Writing cases for the agent SDK suites

The suites under `agent/`, including the per-format folders, share one vocabulary, described in the `$defs` of `conformance_schema.json` and summarised here. `agent/builder/` is the exception, and uses the AST-plus-golden notation described in its own README.

Catalogs under test live in `args`, either as a path relative to `conformance/` or as a document inlined in the case. A registration in `args.catalogs` is a `CatalogConfig`: the pristine document plus the transformers applied to it. An agent case states no protocol version of its own: the version it runs under is the one its catalog document declares, or the one a provider is constructed with. These rules do not vary by version, so they are written once against v1.0.

A case states allowlists literally. Keeping everything is said by applying no transformer, so an empty allowlist keeps nothing.

Parser cases use the part union from the blueprint. `unwrap` returns raw parts, each carrying either `text` or `a2ui_raw` with an `is_final` flag; `parse_response` and `parse_chunk` return parts carrying either `text` or compiled `a2ui` messages. Text that precedes a payload is its own part, which is the difference from the legacy suites under `agent/legacy/`, where one item carried both.

A `create_processor` case can parse a response through the processor it just built, by way of a `then_parse` block holding an `input` and its own `expect` or `expect_error`. It sits beside `expect` rather than inside it because it is a call made on the processor, not a property read off it. Use it only for rules that need negotiation to have happened first; a rule about parsing as such belongs in the per-format `response_parser.yaml`, and one about what a payload compiles to in `compiler.yaml`.

Where a format decides the exact spelling of its output, a case asserts an invariant rather than a string: `expect_round_trip` on `wrap` and `decompile`, `expect_deterministic` on `generate_prompt_snippet`, and `expect_matches_single_shot` on `parse_chunk`, which says chunk boundaries change when parts arrive and nothing else. Prompt cases assert substrings through `expect_contains` and `expect_absent`, because the wording around a catalog belongs to the implementation.

`expect_present` on `compile` covers the narrower case of a single value the format must supply but the protocol does not dictate, such as the message on a check written without one. It lists JSON Pointers into the compiled messages; a harness removes each from what the implementation produced, asserting on the way that it was there and not empty, then compares the remainder against `expect`. The `expect` block therefore omits those paths. Reach for it only when pinning the value would freeze one implementation's wording into the protocol, since everything it covers is a thing no other implementation has to match.

Two error categories carry the load: `ParseError` for text that does not parse, and `ValidationError` for a payload that parses but names something the active catalogs do not declare.

Every catalog fixture lives in `test_data/catalogs/`, and every prompt example fixture in `test_data/examples/`. A case names an example by path, the same way it names a catalog, so an example payload is never inlined in a suite and never carries a free-text label. A generator is therefore checked on what it renders, not on a description a case made up. A catalog states only what it adds: its components, its functions, and the `anyComponent` and `anyFunction` unions over them. The types the protocol already defines are referenced, never copied, so a component writes `{"$ref": "common_types.json#/$defs/DynamicString"}` rather than spelling out what a dynamic string is. The same holds for `Child`, `ChildList`, `DataBinding`, `FunctionCall`, `Action` and `CheckRule`. A `$defs` entry is justified only when the protocol has no name for the thing. Copying a protocol type into a catalog lets the copy drift from the protocol, and a fixture that drifts silently stops testing what it claims to.

The fixtures also follow the published catalogs in leaving their component schemas open. A component schema that closes itself with `additionalProperties` would reject the `id` the message envelope adds, and every expected message in these suites would then be invalid against the protocol. Rejecting a property the catalog does not declare is the envelope's job: `agent_to_renderer.json` combines the envelope's own fields with the catalog component and closes the result with `unevaluatedProperties`. Nested objects inside a catalog, such as a function's `args`, do close themselves, which is what the published catalogs do.
