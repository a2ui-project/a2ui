## Unreleased

- Added `allowed_a2ui_tool_names` to `A2uiPartConverter` and
  `A2uiEventConverter` so allowlisted domain tools can emit validated A2UI
  parts from `A2UI_VALIDATED_JSON_KEY` without swallowing domain error payloads,
  and log a warning when a non-allowlisted tool response carries
  `A2UI_VALIDATED_JSON_KEY`.
- Added `make_tool_ui_callback`, `ToolUiContext`, `ToolUiProducer`,
  `SkipSummarizationPredicate`, and `AfterToolCallbackFn` to `a2ui.adk` for
  building decision-agnostic ADK `after_tool_callback` hooks with in-place
  spoofing protection, collision-free surface IDs, configurable
  `skip_summarization` (boolean or predicate), and stateful or stateless A2UI
  validation (passing `processor_store=None` skips A2UI catalog and topology
  validation).
- Added `make_after_model_ui_callback`, `AfterModelUiContext`,
  `AfterModelUiProducer`, and `AfterModelCallbackFn` to `a2ui.adk.a2a` (lazily
  re-exported from `a2ui.adk`, requiring the `a2a` extra) for appending
  validated A2UI parts to completed model responses (passing
  `processor_store=None` skips A2UI catalog and topology validation as well as
  the `has_format_content` guard).
- Package dependencies updated to require `a2ui-agent-sdk>0.12.1` (for
  `a2ui.utils.commit_or_validate_messages`).
- `A2uiEventConverter`, `A2uiSubagentMap`, `a2ui_rpc_callback` and
  `a2ui_rpc_interceptor` work with `a2a-sdk` 1.x as well as 0.3. The `a2a`
  extra now needs `a2ui-a2a>0.4.0`; with `a2a-sdk` 1.x, use
  `google-adk>=2.14.0`.
  [#4418](https://github.com/a2ui-project/a2ui/pull/4418)
- `A2uiSubagentMap.update_from_server_event` accepts a surface that its owner
  creates again, as ADK's `RemoteA2aAgent` with `a2a-sdk` 1.x delivers a part
  in both a status update and the final artifact. Creating a surface that
  another agent owns still raises `SurfaceIdAlreadyExistsError`.
  [#4418](https://github.com/a2ui-project/a2ui/pull/4418)

## 0.3.0 (2026-11-10)

- `a2ui_rpc_callback` takes `renderer_calls`, a provider of the session's
  `RendererFunctionCalls` such as `A2uiRendererCallsStore.get`, and `catalogs`
  becomes optional (pass one or both). The callback processes each message
  with a `RendererToAgentMessageProcessor` whose
  `on_renderer_function_response` is `RendererFunctionCalls.resolve`, and
  answers the request without running the agent only when every message is
  handled. A response to a call the session didn't make, such as one the
  model wrote, is declined and goes to the agent. Responses that answer
  pending calls always settle them, even in a request that goes to the agent,
  and a malformed one fails the call it names. It needs the `a2a`
  extra. [#3535](https://github.com/a2ui-project/a2ui/issues/3535)
- Add `a2ui_rpc_interceptor`, an `A2aAgentExecutor` interceptor that ends a
  task `completed` when its request held only `callAgentFunction` and
  `rendererFunctionResponse` messages and ADK would end it `working` because
  there was nothing to send back. Other final states are left as they are. It
  needs the `a2a` extra.
  [#3535](https://github.com/a2ui-project/a2ui/issues/3535)
- Add `A2uiRendererCallsStore`, which keeps a `RendererFunctionCalls` for each
  session. `get` returns the session's instance, creating it on first use, and
  is the `renderer_calls` provider of `a2ui_rpc_callback`. `remove` disposes a
  session's instance, which fails its pending calls.
  [#3535](https://github.com/a2ui-project/a2ui/issues/3535)
- Add `a2ui_rpc_callback`, which returns a `before_agent_callback` that
  answers the renderer's A2UI v1.0 `callAgentFunction` messages without
  running the agent. When the user content holds only such calls, it builds a
  `RendererToAgentMessageProcessor` from the agent's catalogs (or from the
  catalogs a provider returns per context, such as the session's
  `A2uiRequestProcessor.active_catalogs`), and returns the
  `agentFunctionResponse` replies as the agent's response, which
  `A2aAgentExecutor` sends as A2UI parts. It reads and writes the parts with
  ADK's own A2A part converters. Any other content, including the renderer's
  `action`, `error` and `rendererFunctionResponse` messages, goes to the agent.
  It needs the `a2a` extra.
  [#3795](https://github.com/a2ui-project/a2ui/pull/3795)
- `SendA2uiToClientToolset` removes the `callAgentFunction` and
  `agentFunctionResponse` messages from the contents sent to the model; the
  session's events keep them. Add `exclude_a2ui_rpc_from_prompt`, a
  `before_model_callback` that does the same for agents without the toolset.
  It needs the `a2a` extra.
  [#3795](https://github.com/a2ui-project/a2ui/pull/3795)
- Package dependencies updated to require `a2ui-agent-sdk>0.10.0` and
  `a2ui-a2a>0.2.0` (for the `a2a` extra).

## 0.2.0 (2026-11-02)

- **BREAKING CHANGE**: `GenAIFileResolver` is removed, along with the
  `FileResolver` it extended in `a2ui-agent-sdk`.
  [#3731](https://github.com/a2ui-project/a2ui/pull/3731)
- **BREAKING CHANGE**: `SendA2uiToClientToolset(a2ui_enabled, a2ui_processor)`
  takes the request's `A2uiRequestProcessor`, or an `A2uiProcessorProvider`
  that returns it per context, instead of catalogs and examples. The processor
  holds the catalogs, the example turns, the inference format and, for a canvas
  agent, the bound `RendererState`. `A2uiCatalogsProvider` and
  `A2uiExamplesProvider` are removed; markdown examples are no longer accepted,
  so pass example turns to `A2uiGenerator` or `A2uiRequestProcessor`. To
  migrate, put `generator.create_processor(capabilities)` in an
  `A2uiProcessorStore` and pass `A2uiProcessorStore.get` as the
  provider. A canvas agent binds its `RendererState` to the processor it puts
  there.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- **BREAKING CHANGE**: The tool reads its argument, renamed from `a2ui_json` to
  `a2ui_payload`, in the processor's inference format (Express by default)
  instead of always reading JSON. It compiles the payload with the format's
  parser, no longer with `parse_and_fix`, validates it against the processor's
  bound state or, without one, with `validate_payload`, and still returns A2UI
  JSON messages for the part converter. The prompt it adds comes from the
  format's prompt generator, and it skips each section (rules, catalogs,
  examples) that the agent's system instruction already holds, such as when the
  instruction includes `processor.prompt_snippet`.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- **BREAKING CHANGE**: `A2uiPartConverter` takes the processor, plus the
  keyword arguments `bypass_tool_check` and `fallback_text`, instead of
  `catalogs`, `parser`, `version` and `state`. It reads text-based A2UI with the
  processor's parser and checks it against the processor's bound state, as a
  response that shows new UI when there is none, so a response that updates a
  surface it does not create is then rejected and logged. Each part is labeled
  with its message's protocol version.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- **BREAKING CHANGE**: `A2uiEventConverter` takes the request's processor, or
  a provider that returns it or None, in the required keyword argument
  `a2ui_processor`, instead of reading catalogs from session state. Its
  `catalogs_key` argument and the `system:a2ui_catalogs` key are removed. When
  the processor's format can stream, it opens one `ResponseStream` per
  response, feeds it each partial ADK event, and closes it on the final event.
  A response is keyed by its invocation and its event's branch or author, so
  the sub-agents of a `ParallelAgent` don't share a stream. A stream that gets
  no event for `stream_idle_timeout` seconds (600 by default), as when a run is
  cancelled, is dropped.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- `A2uiProcessorStore` keeps each session's request processor in memory, since
  ADK's persistent session services save state as JSON and can't hold one. Its
  `get` and `is_enabled` methods are providers for `SendA2uiToClientToolset`
  and `A2uiEventConverter`.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- `SendA2uiToClientToolset` and `A2uiEventConverter` log a warning when they
  get one processor for every request with a `RendererState` bound to it,
  since every conversation would share that state.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- `A2uiEventConverter` now streams responses in the default `ExpressFormat`
  incrementally as statements and progressive strings arrive, rather than waiting
  for the closing `</a2ui>` tag.
  [#3712](https://github.com/a2ui-project/a2ui/pull/3712)
- Tool and parse errors, which may quote the A2UI payload, are logged by type
  at warning level and in full only at debug level.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- Add `A2uiInstruction`, an ADK instruction provider for an agent that writes
  A2UI in its text response. It appends the processor's `prompt_snippet` to
  the agent's own instruction. ADK reads `{name}` session state templates out
  of a string instruction, and the A2UI prompt holds braces that are not state
  keys, such as the `${expression}` in the basic catalog, so a string
  instruction failed with `KeyError: "Context variable not found: 'expression'."`
  under `adk run` and `adk web`. As a provider, `A2uiInstruction` is used as
  it is, while the agent's own instruction keeps its templates.
  [#3763](https://github.com/a2ui-project/a2ui/pull/3763)
- `SendA2uiToClientToolset` no longer adds the prompt's rules and catalog
  schemas a second time when the system instruction already holds the
  processor's whole `prompt_snippet` in the Direct JSON format, whose snippet
  lays the schemas out in one block rather than per section.
  [#3763](https://github.com/a2ui-project/a2ui/pull/3763)

## 0.1.0 (2026-10-17)

- First release. `a2ui.adk` moves here from `a2ui-agent-sdk`, so the agent SDK
  no longer depends on `google-adk` or `google-genai`. Import paths are
  unchanged.
- `A2uiPartConverter` takes its `version` as a `ProtocolVersion`, or a version
  string with or without a leading "v". It defaults to `ProtocolVersion.V0_8`.
- The ADK-to-A2A converters (`A2uiPartConverter`, `A2uiEventConverter`) and the
  A2A orchestration helpers (`A2uiSubagentMap`, `SurfaceIdAlreadyExistsError`)
  need the `a2a` extra: `pip install "a2ui-adk[a2a]"`. `a2ui.adk` imports them
  lazily, so `SendA2uiToClientToolset` works without the extra.
- `SendA2uiToClientToolset` supports multiple catalogs. Its `a2ui_catalog`
  argument is now `a2ui_catalogs`, which takes a sequence of catalogs or an
  `A2uiCatalogsProvider` (replacing `A2uiCatalogProvider`) that returns one.
  The tool describes every catalog in its prompt and validates payloads
  against all of them, and `get_part_converter` passes all of them on.
- `A2uiEventConverter` reads catalogs from the `system:a2ui_catalogs`
  session-state key by default, instead of `system:a2ui_catalog`. Its
  `catalog_key` argument is renamed to `catalogs_key`.
- Add `GenAIFileResolver`, a `FileResolver` that returns
  `google.genai.types.Part` objects. It takes over `to_genai_part`,
  `resolve_all_to_genai_parts` and the `genai_parts` default of
  `as_tool_decorator` from `FileResolver`.
