## Unreleased

- Update `parse_content_to_parts` to accept `A2uiRequestProcessor` alongside
  `Parser` (running synchronous catalog-only pipelines and raising
  `RuntimeError` when async message transformers such as `MacroExpander` are
  configured), add `aparse_content_to_parts` for async message transformers and
  macros, update `stream_response_to_parts` to accept `AsyncResponseStream`
  from `A2uiRequestProcessor.aopen_stream()`, and require
  `a2ui-agent-sdk>0.13.0`
  ([#4535](https://github.com/a2ui-project/a2ui/pull/4535)).

## 0.5.0 (2026-12-02)

- Add `a2a-sdk` 1.x support alongside 0.3 (`a2a-sdk>=0.3.0,<2`). Add
  `get_a2ui_data`, which returns a part's A2UI message as a dict, and update
  `get_a2ui_datapart`, `get_a2ui_messages`, `renderer_capabilities_from_message`
  and the extension helpers to work on both generations. On 1.x,
  `get_a2ui_datapart` returns a read-only copy of the part's `data` and
  `metadata` (typed as `A2uiDataPartView`), numbers that are whole read back as
  `int`, and `try_activate_a2ui_extension` returns the version without
  recording it, since 1.x has no `RequestContext.add_activated_extension`.
  [#4418](https://github.com/a2ui-project/a2ui/pull/4418)
- `create_a2ui_part` adds the `version` field to a message that lacks one when
  a `version` for v0.9 or later is passed, so the version is given once:
  `create_a2ui_part({"deleteSurface": {...}}, version="0.9")` sends
  `"version": "v0.9"`. A message's own `version` is kept, and the dictionary
  passed in isn't modified. The helpers that take a `version` and build parts
  with it, such as `create_a2ui_parts` and `to_a2a_parts`, do the same.
  [#4416](https://github.com/a2ui-project/a2ui/pull/4416)

## 0.4.0 (2026-11-17)

- Add `renderer_capabilities_from_message(message, version)` to read and
  validate A2UI renderer capabilities from an inbound A2A `Message` across
  `message.metadata`, `DataPart.metadata`, and legacy `DataPart.data["metadata"]`.
  [#4013](https://github.com/a2ui-project/a2ui/pull/4013)
- Package dependency updated to require `a2ui-agent-sdk>0.11.0`.
  [#4258](https://github.com/a2ui-project/a2ui/pull/4258)

## 0.3.0 (2026-11-10)

- Add `get_a2ui_messages`, which returns the A2UI messages in an A2A message's
  A2UI parts, and `create_a2ui_parts`, which wraps A2UI messages, such as the
  replies of `RendererToAgentMessageProcessor`, as A2UI parts. Models are
  serialized as `to_message_dicts` serializes them, with only the fields that
  were set, so an `agentFunctionResponse` keeps a `value` of `None`, and a
  model's default `version` is written for v0.9 and later.
  [#3795](https://github.com/a2ui-project/a2ui/pull/3795)
- Add `extract_a2ui_json_to_parts` to extract text and `<a2ui-json>` blocks into
  A2A parts without requiring a `Catalog` or `Parser`. A block that is unclosed,
  is not JSON, or is not a JSON object or array of objects is logged and
  skipped. A block whose open tag is missing starts at the first line that
  opens a JSON array or object. Requires an `a2ui-agent-sdk` release later than
  0.10.0.
  [#3790](https://github.com/a2ui-project/a2ui/pull/3790)

## 0.2.0 (2026-11-02)

- `create_a2ui_part` labels a part with the message's own `version` field when
  no `version` is passed, so a v0.9.1 or v1.0 message gets the current A2UI MIME
  type. [#3299](https://github.com/a2ui-project/a2ui/pull/3299)
- `parse_content_to_parts` logs a parse error, which may quote the response,
  by type at warning level and in full only at debug level.
  [#3299](https://github.com/a2ui-project/a2ui/pull/3299)

## 0.1.0 (2026-10-17)

- First release. `a2ui.a2a` moves here from `a2ui-agent-sdk`, so the agent SDK
  no longer depends on `a2a-sdk`. Import paths are unchanged.
- **BREAKING**: `try_activate_a2ui_extension` returns the `ProtocolVersion` of
  the activated extension instead of its version string, so
  `ProtocolVersion.V0_9` instead of `"0.9"`. It only activates extensions whose
  version is a `ProtocolVersion`.
- `get_a2ui_extension_uri`, `get_a2ui_agent_extension` and `create_a2ui_part`
  take a `ProtocolVersion`, or a version string with or without a leading "v".
  Previously a `ProtocolVersion` or a "v"-prefixed string produced an invalid
  URI such as `.../a2ui/vv0.9`.
- **BREAKING**: `stream_response_to_parts(stream, token_stream, version=None)`
  takes the `ResponseStream` that reads the response, such as one from
  `A2uiRequestProcessor.open_stream()`, instead of a `Parser`. It closes the
  stream after the last token, so text held back as a possible tag is emitted
  and a block left open raises. A canvas agent opens the stream with the
  `RendererState` it keeps.
- **BREAKING**: `parse_stream_chunk_to_parts` is removed. Feed chunks to a
  `ResponseStream` instead.
- **BREAKING**: The deprecated `parse_response_to_parts` is removed. Parse the
  response with `A2uiRequestProcessor.parse_response()` and convert the result
  with `to_a2a_parts`, or use `parse_content_to_parts` with a `Parser`.
- `to_a2a_parts(response_parts, version=None)` converts parsed response parts
  into A2A parts: a `TextPart` for each text part and a `DataPart` for each
  A2UI message.
- `parse_content_to_parts` takes a keyword-only `state`, the `RendererState` a
  canvas agent keeps, so a response that updates a surface from an earlier
  turn is checked against it instead of dropped.
